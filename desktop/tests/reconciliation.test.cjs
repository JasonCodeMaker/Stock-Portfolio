const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { createBook, createAccount, saveBrokerValue, savePrice } = require("../out/ledger.cjs");
const { addManual, batch, compareStatement } = require("../out/services.cjs");
const { loadBook, dashboard, externalFlows, positions } = require("../out/flows.cjs");
const { reconciliation, reconcile, compareSnapshot, suggestImport, confirmImports } = require("../out/reconciliation.cjs");
const date = "2026-11-23";
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"stock-rec-"));
  const key = Buffer.from("raw:" + require("node:crypto").randomBytes(32).toString("hex"));
  const db = createBook(path.join(dir,"test.sqlite"),key);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const account = createAccount(db,"Test","AUD");
  const add = (amount,currency="AUD",type="DEPOSIT",day=date) => addManual(db,{account,amount,currency,type,date:day});
  const save = (cash,options={}) => saveBrokerValue(db,account,{date,base:"AUD",source:"Webull AU",cash,positions:[],nav:100,...options});
  const state = () => {const b=loadBook(db);return reconciliation(b,b.accounts,b.latest)};
  const find = (kind="cash") => state().rows.find(r=>r.kind===kind);
  const apply = (action,kind="cash",days) => reconcile(db,{action,tokens:[find(kind).token],days});
  const undo = () => reconcile(db,{action:"undo",id:state().history.find(r=>!r.undone).id});
  return {db,account,add,save,state,find,apply,undo};
}
test("sub-cent USD precision is retained and never holds a trade suggestion or blocks statement confirmation",async t=>{
  const {db,account,add,save,find}=fixture(t);
  add("1.5463","USD");save({USD:"1.54"},{nav:2.31});
  savePrice(db,"FX:USD/AUD",date,1.5,"test");
  assert.equal(find().status,"tiny");
  assert.equal(find().delta,"-0.0063");
  assert.equal(find().ledger,"1.5463");
  assert.equal(compareStatement(db,{account,date,cash:{USD:"1.54"}}).ok,true);
  assert.equal((await dashboard(db,{ids:"all"})).byAccount[0].cashComparison,null);
  save({USD:"1.5363"});
  assert.equal(find().minor,true);
  assert.equal(compareStatement(db,{account,date,cash:{USD:"1.5363"}}).ok,false);
  assert.equal((await dashboard(db,{ids:"all"})).byAccount[0].cashComparison,null);
  save({USD:"0.5463"});
  assert.equal((await dashboard(db,{ids:"all"})).byAccount[0].cashComparison.differences.length,1);
});
test("dated balance adjustment is reversible and never treated as external cash",t=>{
  const {db,account,add,save,find,apply,undo}=fixture(t);
  add(102);save({AUD:100});
  const stale=find().token;
  apply("adjust");
  assert.equal(find().ledger,"100");
  assert.equal(find().status,"fixed");
  assert.equal(externalFlows(loadBook(db),[account],"2026-11-21",date),102);
  assert.throws(()=>reconcile(db,{action:"adjust",tokens:[stale]}));
  undo();
  assert.equal(find().ledger,"102");
  assert.equal(find().status,"manual");
});
test("ignore survives identical sync, respects reminder day, reopens on a changed gap or new evidence",t=>{
  const {db,account,add,save,find,apply,state,undo}=fixture(t);
  add(102);save({AUD:100});apply("ignore","cash",7);
  save({AUD:100});
  assert.equal(find().status,"ignored");
  const book=loadBook(db);
  assert.equal(compareSnapshot(book,{id:account},book.brokerValues.get(account)[0],book.decisions,state().history[0].until)[0].status,"manual");
  undo();apply("ignore");
  add(20,"AUD","DEPOSIT","2026-11-24");save({AUD:120},{date:"2026-11-24"});
  assert.equal(find().status,"ignored");
  save({AUD:122},{date:"2026-11-24"});assert.equal(find().status,"ok");
  save({AUD:120},{date:"2026-11-24"});assert.equal(find().status,"manual");
  apply("ignore");add(1);add(1,"AUD","FEE");assert.equal(find().status,"manual");
});
test("a later broker fee identifies a prior adjustment without requiring a second fee",async t=>{
  const {db,account,add,save,find,apply,undo}=fixture(t);
  add(102);save({AUD:100});apply("adjust");
  await batch(db,account,"webull",{activities:[{broker:"webull",brokerRecordId:"fee:01",date:date+"T12:00:00Z",
    activityType:"FEE",currency:"AUD",amount:2,symbol:""}]},"Webull",true);
  assert.equal(find().status,"auto");
  assert.equal(find().reason,"replace");
  apply("replace");assert.equal(find().ledger,"100");
  undo();assert.equal(find().ledger,"98");
  undo();assert.equal(find().ledger,"100");
});
test("adopting a known holding uses dated evidence with no fabricated cost and allows undo",t=>{
  const {db,account,add,save,find,apply,undo}=fixture(t);
  add(1000);
  addManual(db,{account,date,type:"BUY",symbol:"ABC",mic:"XASX",currency:"AUD",quantity:10,price:10});
  save({AUD:900},{positions:[{symbol:"ABC",currency:"AUD",mic:"XASX",quantity:12}]});
  apply("holding","holding");
  assert.equal(find("holding").ledger,"12");
  assert.equal(db.prepare("SELECT local_cost FROM sp_holding_evidence").get().local_cost,null);
  undo();assert.equal(find("holding").ledger,"10");
});
test("NAV decisions never post cash and local valuation can be restored",async t=>{
  const {db,add,save,find,apply,undo}=fixture(t);
  add(100);save({AUD:100},{nav:105});
  assert.equal(find("nav").delta,"5");
  apply("local","nav");
  assert.equal((await dashboard(db)).byAccount[0].total,100);
  undo();
  assert.equal((await dashboard(db)).byAccount[0].total,105);
  assert.equal(find().ledger,"100");
});
test("only a validated complete broker preview can be batch confirmed, with rollback, deduplication and reversal",async t=>{
  const {db,account,add,state,undo}=fixture(t);
  add(80);
  const valuation={date,base:"AUD",source:"Webull AU",cash:{AUD:"100"},positions:[],nav:100};
  const report={valuation,activities:[{broker:"webull",brokerRecordId:"funds:test",date:date+"T12:00:00Z",
    activityType:"DEPOSIT",amount:20,currency:"AUD",symbol:""}]};
  const preview = async()=>suggestImport(db,await batch(db,account,"webull",report,"Webull"),valuation);
  const p=await preview();
  assert.ok(p);
  const previews=new Map([["key",{account,broker:"webull",report,source:"Webull"}]]);
  const req={preview:"key",token:p.token};
  await assert.rejects(confirmImports(db,[req,{preview:"missing"}],previews,batch));
  const cash=()=>positions(loadBook(db),{id:account},date).cash.get("AUD").toFixed();
  assert.equal(cash(),"80");assert.equal(state().history.length,0);
  await confirmImports(db,[req],previews,batch);
  assert.equal(cash(),"100");assert.equal(await preview(),null);
  assert.equal(state().history[0].action,"import");
  undo();assert.equal(cash(),"80");assert.ok(await preview());
});

test("replace a prior adjustment and confirm a late fee atomically before it can double-post",async t=>{
  const {db,account,add,save,find,apply,undo}=fixture(t);
  add(102); save({AUD:100}); apply("adjust");
  const valuation={date,base:"AUD",source:"Webull AU",cash:{AUD:"100"},positions:[],nav:100};
  const report={valuation,activities:[{broker:"webull",brokerRecordId:"fee:late",date:date+"T12:00:00Z",
    activityType:"FEE",amount:2,currency:"AUD",symbol:""}]};
  const p=suggestImport(db,await batch(db,account,"webull",report,"Webull"),valuation);
  assert.equal(p.reversals.length,1);
  const previews=new Map([["key",{account,broker:"webull",report,source:"Webull"}]]);
  await confirmImports(db,[{preview:"key",token:p.token}],previews,batch);
  assert.equal(find().ledger,"100");
  undo();assert.equal(find().ledger,"100");
  undo();assert.equal(find().ledger,"102");
});
