# Webull 美股与双券商换汇核对

本文说明 Stock Portfolio 如何记录 Webull Australia 和 IBKR 的交易，以及如何复核组合的澳元金额。核对日期为 2026-12-12。

## 先核对旧记录

在「导入与对账」重新同步 Webull，检查预览中的代码、交易所、币种、股数、价格、费用和更正行。确认后再核对两种现金余额。自动同步只覆盖近六个月，更早的记录需要日期和成交编号可核对的文件。

旧版在 Webull 订单缺少市场时默认选择 XASX、AUD 和 `.AX` 行情代码，统一写成普通股票。即使已识别 USD，也可能因缺少上市交易所而无法获取报价。新版对旧版标记为 `webull-listing-v2` 的记录，仅在原券商编号、交易日、代码、方向、股数、单价、费用和税额均相符、没有人工更改且新证据明确支持美股时，预览原位更正。保留原记录 ID 和更正历史。冲突进入待核对。原有同名澳股及其报价保留。

在「导入与对账」选择账户并点「同步 Webull AU」，或同步全部账户。如提示连接资金记录，请在 Webull 澳洲官网窗口完成验证。应用读取该账户 [Funds Records](https://www.webull.com.au/center/fund-list) 的 Deposit 和 Currency Exchange 两个历史标签。即使接口已经提供了入金，也会检查换汇。读取历史不会发起换汇。

同步只读取状态为 Completed 的换汇，按 Completed By 的当地日期记账。预览中的两行分别取自详情中的 Convert 和 To。核对币种和金额后确认导入。汇率显示值有舍入，不能用它反推到账金额。已经入账的同一笔流水再次同步时跳过，和其他来源疑似重复的记录会提示核对。换汇不增加净入金。Webull 把点差计在兑换价里，无需再填一次。[Webull 澳元结算](https://www.webull.com.au/help/faq/2037) · [Webull 点差](https://www.webull.com.au/help/faq/2041-How-is-the-FX-fee-calculated)

## 同步缺少现金流水时

「配置分析」按照账本的持仓和各币种现金计算总资产。某一币种为负时，按汇率折成澳元后从总资产扣除。只要总资产可用且大于零、没有证券空头，就可以计算占比。净现金为负时，方框图单列扣除额，图内正值的占比合计可以超过 100%。

若账本余额与最近一次券商快照有差异，点「核对现金」查看快照日期、两边余额和差额。先同步 Webull，确认导入后再核对余额。若官网验证过期或部分记录不可用，重新连接资金记录。仍有差异时再核对结单中的费用和资金流水。只有一边金额的换汇暂缓导入。余额差额不会自动入账。核对期间，目标偏离使用账本估算，暂不显示买卖金额。

多笔换汇可以按结单整理成单独的 UTF-8 CSV，通过 Webull 账户的文件导入入口预览。下面是应用支持的七列格式，示例数字仅用于说明。券商成交导出文件仍按原格式导入。

```csv
Activity ID,Date,From Currency,From Amount,To Currency,To Amount,Status
example-fx-01,2026-11-23,AUD,75,USD,49.8765,Completed
```

每行对应一笔已完成的换汇，填写券商流水编号、日期、卖出和买入的币种及正数金额。没有可核对的编号或有单列手续费时，改用手动记账。预览中核对换出和换入两行，再确认导入。两行都属于同一账户内部的资金变动，不增加净入金。

## 上市地和 ETF

- [Webull 历史订单](https://developer.webull.com.au/apis/docs/reference/order-history/)的成交字段可能没有币种。结合订单详情、代码后缀、市场、交易时段和[持仓币种](https://developer.webull.com.au/apis/docs/reference/account-position/)核对。支持交易时段为 CORE 不能单独确定市场。矛盾或仍不能区分的记录进入待核对。美国交易日优先采用明示日期，有时区的成交时间按[美东 20 点的隔夜分界](https://www.webull.com.au/help/faq/1596-24-hour-trading)处理。无时区的 CSV 保留文件日期。
- 确认美元市场后，查询 [Webull 美国证券资料](https://developer.webull.com.au/apis/docs/reference/instrument-list/)，读取交易所和 `sub_category`。订单的 `EQUITY` 也可能是 ETF。允许自动行情时，可用同代码、美元、美国交易所的 Yahoo 行情元数据补齐，校验证券名称中的 ETF 标识。用户指定的类别有优先权。缺少资料时预览会提示，后续同步可补齐。
- [上市公告](https://www.nasdaqtrader.com/TraderNews.aspx?id=ETP2026-193)和[发行方资料](https://www.direxion.com/product/daily-anthropic-bull-bear-etfs-anto-antd)确认 ANTD 是在 Nasdaq 上市、目标为标的每日反向两倍表现的 ETF。应用按 XNAS、USD、ANTD 匹配行情。ETF 分类不代表已取得基金成分，也不把杠杆基金当作直接持有标的。IVV 的 ARCX 美元份额与 XASX 澳元份额分别取 IVV 和 IVV.AX 行情。

## 三种汇率各自用于什么

在「总览 → 汇率影响 → 分账户明细」查看实际换汇和券商记录。比较口径统一写成每 1 美元折合多少澳元。

| 用途 | 计算和证据 |
| --- | --- |
| 实际成交与含费汇率 | Webull 采用实际卖出、买入金额，保留已包含的点差。IBKR 采用 CASH 逐笔成交的币对、方向、数量和 `proceeds` 或 `tradeMoney`，缺失时用数量乘成交价。净现金可能为零或已含费用，只有没有费用时才作为最后的金额依据。单列佣金和税按实际币种扣一次。买入美元用澳元净支出除以美元净到账，卖出美元用澳元净到账除以美元净支出。各账户、各方向分别按金额合计后相除。缺少两边金额、涉及其他货币的换汇不参与该双币统计。[IBKR Flex 字段](https://ibkrguides.com/reportingreference/reportguide/tradesfq.htm) · [IBKR 手动与自动换汇费用](https://www.interactivebrokers.com.au/en/pricing/commissions-spot-currencies.php?re=apac) |
| 券商核对 | IBKR 的每日汇率、结单折算率、逐笔 `fxRateToBase` 各有日期和适用基币，逐笔报表率不能替代真实换汇。Webull [余额接口](https://developer.webull.com.au/apis/docs/reference/account-balance/)给出澳元总计与分币种小计。仅有 AUD 和 USD 且资料齐全时，从美元绝对金额较大的一项估算折算率，即（澳元总计 − 澳元分项）÷ 美元分项。要求现金和证券两项折算后分别相差不超过 A$0.02。以 ≈ 标注，只用于该快照核对。两家都保留各自的报表日期和净值。[IBKR 每日汇率](https://www.ibkrguides.com/reportingreference/reportguide/basecurrencyexchangerate.htm) |
| 组合市值与复盘 | 市场收盘取 Yahoo Finance 的 AUDUSD=X，单位是每澳元可兑美元数。澳元价值 = 美元金额 ÷ AUDUSD。对直接输入的 USD/AUD 则乘以该汇率。取估值日或之前最近一笔，同日优先级更高的手工记录优先。各账户的真实成交已经改变了各自的现金。持仓、美元现金、收益复盘和美元基准在同一日使用可比的市场收盘序列。没有可用的公共汇率时只能用本账户的折算证据，不能借用另一家券商的数据。缺失时保留缺口。参考[澳储行报价方向](https://www.rba.gov.au/statistics/frequency/exchange-rates.html)及[当前估值约定](adr/0006-current-valuation-and-market-closes.md)。 |

持仓成本含证券交易费用，以剩余原币平均成本按估值日汇率显示。它和原始澳元扣款可能不同。卖出盈亏按卖出日、分红按到账日折算。换汇是内部资金移动，不计入外部投入。每笔换汇相对当日市场收盘的差额包含时点与点差影响，单靠这个差额无法还原券商准确加价。分账户明细只解释已产生的金额，汇差与单列费用已分别进入[期间盈亏归因](adr/0005-gain-breakdown-and-daily-change.md)，无需重复相加。

## 双账户算例

以下为自动化测试数据。两家各存入 A$200，各换得 US$100，再各买入 US$50 的证券。股价不变，换汇日每美元值 A$1.50，次日值 A$1.60。

| 账户 | 澳元支出 | 每美元实际成本 | 剩余澳元 | 次日市值含现金 | 期间盈亏 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Webull | 154，点差已含 | 1.54 | 46 | 206 | +6 |
| IBKR | 151 加 1 佣金 | 1.52 | 48 | 208 | +8 |
| 合计 | 306 | 分账户计算 | 94 | 414 | +14 |

每家有 US$50 证券和 US$50 现金。次日纯市场汇率影响为 US$200 × 0.10 = A$20。换汇日相对收盘价的成交差额为 Webull −A$4、IBKR −A$1，期间汇率盈亏共 +A$15。再计入单列佣金 −A$1，投资盈亏为 +A$14。若直接用市场汇率推算扣款，就会漏掉实际支出差异。
