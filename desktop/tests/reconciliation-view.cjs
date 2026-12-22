// Run against the built desktop using an isolated demo profile.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resizeContent } = require("./fixtures/display.cjs");
const root = path.join(__dirname, "..");
const interactive = process.argv.includes("--preview");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stock-reconciliation-"));
const env = { ...process.env, STACK_PORTFOLIO_TEST_DIR:directory, STACK_PORTFOLIO_HEADLESS:"1",
  STACK_PORTFOLIO_LOCALE:"zh-CN", STACK_PORTFOLIO_TEST_SOURCE:path.join(directory,"empty") };
delete env.ELECTRON_RUN_AS_NODE;
if (interactive) delete env.STACK_PORTFOLIO_HEADLESS;
async function verify() {
  const app = await electron.launch({ executablePath:require("electron"), args:[root], env, timeout:30000 });
  let p;
  try {
    assert.equal(await app.evaluate(({app}) => app.getPath("userData")),directory);
    p = await app.firstWindow();
    p.setDefaultTimeout(9000);
    const errors=[];
    p.on("pageerror", e=>errors.push(e.message));
    const button = (name,scope=p) => scope.getByRole("button",{name,exact:typeof name==="string"});
    const home=await p.evaluate(()=>window.portfolio.home());
    if(!home.mode && !home.hasReal && !home.onboardingSeen) await button("暂时跳过").click();
    await button(/^打开示例账本/).click();
    await p.getByRole("heading",{name:"总览",exact:true}).waitFor();
    await app.evaluate(async ({app,safeStorage},{root,directory})=>{
      if(app.getPath("userData")!==directory) throw Error("Not a test profile");
      const from=process.getBuiltinModule("node:module").createRequire(root+"/package.json");
      const {openDatabase,localKey}=from("./bookStorage.cjs");
      const db=openDatabase(directory+"/sample.sqlite",localKey(directory,safeStorage,false),{existing:true});
      const {createAccount,saveBrokerValue,savePrice}=from("./out/ledger.cjs");
      const {addManual,batch}=from("./out/services.cjs");
      const {loadBook}=from("./out/flows.cjs");
      const {reconciliation,reconcile}=from("./out/reconciliation.cjs");
      const date="2026-11-23";
      try {
        const account=createAccount(db,"Webull Main","AUD");
        addManual(db,{account,date,currency:"USD",amount:1.5463,type:"DEPOSIT"});
        addManual(db,{account,date,currency:"AUD",amount:258.08,type:"DEPOSIT"});
        savePrice(db,"FX:USD/AUD",date,1.5,"close");
        const second=createAccount(db,"IBKR Main","AUD");
        for(const currency of ["AUD","USD"]) addManual(db,{account:second,date,currency,amount:102,type:"DEPOSIT"});
        saveBrokerValue(db,second,{date,base:"AUD",source:"IBKR Flex",cash:{USD:100,AUD:100},positions:[],nav:250});
        for(const currency of ["AUD","USD"]) {
          const book=loadBook(db);
          const row=reconciliation(book,[{id:second}],date).rows.find(r=>r.currency===currency);
          reconcile(db,{action:"adjust",tokens:[row.token]});
        }
        await batch(db,second,"ibkr",{activities:["AUD","USD"].map(currency=>({
          broker:"ibkr",brokerRecordId:"fee:"+currency,date:date+"T12:00:00Z",activityType:"FEE",currency,amount:2,symbol:""
        }))},"IBKR",true);
        const shares=createAccount(db,"ASX","AUD");
        addManual(db,{account:shares,date,type:"DEPOSIT",amount:250,currency:"AUD"});
        addManual(db,{account:shares,date,type:"BUY",quantity:10,price:10,symbol:"ABC",mic:"XASX",currency:"AUD"});
        saveBrokerValue(db,shares,{date,base:"AUD",source:"Webull AU",cash:{AUD:149.7},positions:[
          {symbol:"ABC",currency:"AUD",mic:"XASX",quantity:12,price:10}
        ],nav:269.7});
        saveBrokerValue(db,account,{date,source:"Webull AU",base:"AUD",cash:{USD:1.54,AUD:256.08},positions:[],nav:258.39});
      }finally{db.close()}
    },{root,directory});
    await p.getByLabel("估值日").fill("2026-11-23");
    await p.getByText("正在查看 2026-11-23").waitFor();
    await button("导入与对账",p.getByRole("navigation",{name:"页面"})).click();
    await button(/^账户核对/,p.locator(".rc-tabs")).click();
    await button("预览并修正").waitFor();
    await p.screenshot({path:path.join(root,"out","review-all.png")});
    if (interactive) {
      console.log("Isolated demo ready",directory);
      await app.waitForEvent("close",{timeout:0});
      return;
    }
    await button("预览并修正").click();
    const modal = p.getByRole("dialog");
    assert.equal(await modal.getByRole("checkbox").count(),2);
    await modal.getByRole("checkbox").first().uncheck();
    await button(/确认保存.*1/,modal).click();
    await modal.waitFor({state:"hidden"});
    await p.locator(".rc-metrics").getByText("1",{exact:true}).first().waitFor();
    await button(/Webull Main/,p.locator(".acct-list")).click();
    const detail=p.locator(".rc-detail");
    await button("采用券商余额",detail).waitFor();
    for(const [w,h] of [[1600,900],[1280,800],[1100,740]]) {
      await resizeContent(app,p,w,h);
      await p.screenshot({path:path.join(root,"out","review-"+w+".png")});
      assert.deepEqual(await p.locator(".rc,.rc-item,.rc-values,.rc-detail,.rc-metrics").evaluateAll(items=>
        items.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[]);
    }
    await button(/^已通过/,p.locator(".rc-metrics")).click();
    assert.match(await detail.innerText(),/−0.0063/);
    await button(/^所有待办/,p.locator(".rc-metrics")).click();
    await button("忽略差异",detail).click();
    await p.getByLabel("7 天后提醒").check();
    const confirm=()=>button("确认保存",p.getByRole("dialog")).click();
    await confirm();
    await p.getByRole("dialog").waitFor({state:"hidden"});
    await button("核对历史",p.locator(".rc-tabs")).click();
    await button("恢复提醒").click();
    await confirm();
    await p.getByRole("dialog").waitFor({state:"hidden"});
    await button(/^账户核对/,p.locator(".rc-tabs")).click();
    await button("采用券商余额",detail).click();
    await confirm();
    await p.getByRole("dialog").waitFor({state:"hidden"});
    await button("核对历史",p.locator(".rc-tabs")).click();
    await button("撤销").click();
    await confirm();
    await p.getByRole("dialog").waitFor({state:"hidden"});
    assert.deepEqual(errors,[]);
    console.log("Reconciliation split view, precision, reminders, cash adoption and undo verified");
  } catch(e) {
    if(p) console.log((await p.locator("body").innerText()).slice(-1300));
    throw e;
  } finally {
    if (!interactive || !p?.isClosed()) await app.close();
    if (!interactive) fs.rmSync(directory,{recursive:true,force:true});
  }
}
verify().catch(e=>{console.error(e);process.exitCode=1});
