/* Shared Chinese/English language switcher and live DOM translator. */
(() => {
  'use strict';
  const STORAGE_KEY = 'cananalysis-language';
  const SKIN_KEY = 'cananalysis-skin';
  const exact = new Map(Object.entries({
    '中文':'Chinese','语言切换':'Language','本站栏目':'Site sections','栏目导航':'Site navigation','CAN报文解析':'CANAnalysis',
    '首页':'Home','在线连接':'Online Connection','离线分析':'Offline Analysis','离线报文解析':'Offline Message Analysis','CAN报文解析':'CAN Message Analysis','格式转换':'Format Conversion','27930解析':'GB/T 27930 Parsing','27930报文分析':'GB/T 27930 Analysis','J1939分析':'J1939 Analysis','友情链接':'Links','关于本站':'About','2015离线':'2015 offline','进入2015离线分析':'Open 2015 offline analysis','基础离线':'Basic offline','进入基础离线分析':'Open basic offline analysis',
    '首页 · CANAnalysis':'Home · CANAnalysis','离线报文解析 · CANAnalysis':'Offline Message Analysis · CANAnalysis','CAN报文解析 · CANAnalysis':'CAN Message Analysis · CANAnalysis','在线连接 · CANAnalysis':'Online Connection · CANAnalysis','格式转换 · CANAnalysis':'Format Conversion · CANAnalysis','关于本站 · CANAnalysis':'About · CANAnalysis','27930解析 · CANAnalysis':'GB/T 27930 Parsing · CANAnalysis','J1939分析 · CANAnalysis':'J1939 Analysis · CANAnalysis',
    'GB/T 27930—2015 离线分析读取本地经典 ASC、BLF 或 ZLG CANTest 文本。多包使用日志里已经出现的 BAM 或 RTS/CTS/EOM 重组，本页不发送。导入后按时间线回放，播放不再重新解析。这不是实物验收，也不是协议一致性认证。合成样例不等于真实设备兼容。':'GB/T 27930-2015 offline analysis reads a local classic ASC file, BLF log or ZLG CANTest text. Multipacket data is reassembled from BAM or RTS/CTS/EOM frames already in the log. This page does not transmit. After import it replays the timeline, and playback does not parse the file again. This is not physical acceptance and not a protocol conformance claim. A synthetic sample is not evidence of real-device compatibility.',
    '位域按 GB/T 27930—2015 报文格式解码。RTS/CTS 只重组日志中的数据帧。BMV、BMT、BSP 不作为解码成功。超出规定长度且用 FF 补齐时标明不符合长度要求。电流、超时和 BSM 异常只作提示，不是故障结论。GB/T 27930-2011 和 GB/T 27930-2023 不在本次范围。未知报文不会被当成故障。':'Bit fields follow the GB/T 27930-2015 message layout. RTS/CTS reassembles only data frames already in the log. BMV, BMT and BSP are not treated as decoded. A payload past the specified length and padded with FF is marked as not meeting the length requirement. Current, timeout and BSM anomalies are hints, not fault conclusions. GB/T 27930-2011 and GB/T 27930-2023 are out of scope. Unknown frames are not called faults.',
    '在浏览器本地读取经典 ASC 或 BLF，按已核对的 GB/T 27930-2015 报文做离线识别。不是一致性认证，也不连接车辆。':'Reads a classic ASC or BLF locally in the browser and identifies checked GB/T 27930-2015 messages offline. This is not a conformance claim and it does not connect to a vehicle.',
    '2015 离线':'2015 offline','事件总表（与上方时间线重复，默认折叠）':'Event table (duplicates the timeline above and starts collapsed)','选择经典 ASC 或 BLF':'Choose a classic ASC or BLF file','加载 ASC 或 BLF 文件':'Load an ASC or BLF file','加载ASC/BLF':'Load ASC/BLF','这一页只读取 ASC 和 BLF，不读取 ZLG 文本。':'This page reads ASC and BLF only, not ZLG text.','周立功 USBCAN-I/II 没有已确认的只听参数，不能连接。':'ZLG USBCAN-I/II has no confirmed listen-only setting and cannot be connected.','选择经典 ASC、BLF 或 ZLG 文本':'Choose a classic ASC, BLF or ZLG text file','ZLG 时间默认按 0.1 ms/计数推测。播放时钟用日志时间，不用 CTS 下发的日历时间。':'ZLG time defaults to 0.1 ms per count. Playback uses log time, not the calendar time carried by CTS.','识别到 ZLG CANTest 表头，但没有读出数据帧。':'A ZLG CANTest header was recognized, but no data frames were read.','未读出数据帧。这份文件既不是可解析的经典 ASC 或 BLF，也不是 ZLG CANTest 导出。':'No data frames were read. This file is neither a classic ASC or BLF log nor a ZLG CANTest export.',
    '未进入主会话':'Not in a main session','未开始':'Not started','未开始 / 前一会话残留':'Not started / residue from the previous session','中止 / 错误：无':'Stop / error: none','中止 / 错误':'Stop / error','中止或错误':'Stop or error','开始':'Start','暂停':'Pause','复位到第一帧':'Reset to the first frame','复位到当前播放范围的第一帧':'Reset to the first frame of the current range','进度':'Progress','上一帧':'Previous frame','下一帧':'Next frame','上一个关键事件':'Previous key event','下一个关键事件':'Next key event','会话':'Session','全部按时间连续播放':'Play all in time order','自定义倍率':'Custom rate','跳过长空白':'Skip long gaps','按帧步进':'Step one frame at a time','相对第一帧':'Relative to the first frame','原始日志时间':'Original log time',
    '当前帧':'Current frame','源地址':'Source address','原始数据':'Raw data','报文':'Message','本帧字段':'Fields in this frame','多包':'Multipacket','截至当前时刻':'Snapshot through the current time','阶段':'Stage','需求电压':'Requested voltage','需求电流':'Requested current','BCS 电压':'BCS voltage','BCS 电流':'BCS current','CCS 电压':'CCS voltage','CCS 电流':'CCS current','最高单体电压':'Highest cell voltage','最高温度':'Highest temperature','BSM 告警':'BSM alarms','仅 27930 主节点':'27930 main nodes only','含非主节点':'Include other nodes','仅关键事件':'Key events only','按时间排序的报文':'Frames in time order','握手、辨识、参数配置、充电、结束阶段':'Handshake, identification, parameter configuration, charging and end','握手':'Handshake','辨识':'Identification','参数配置':'Parameter configuration','充电':'Charging','结束':'End','按间隔和重新握手切开的会话':'Sessions split by a gap or a new handshake','残留':'Residue','状态':'Status','字段':'Fields','原始帧':'Raw frames','代码':'Code','说明':'Description',
    '经典 CAN 的 SAE J1939-21 离线分析读取本地 ASC 或 BLF。它显示 29 位标识符里的优先级、保留位、数据页、PF、PS 和源地址，并按 PDU1/PDU2 归一 PGN。没有 J1939DA，未知 PGN 只显示编号和原始数据。这不是一致性认证。':'Classic-CAN SAE J1939-21 offline analysis reads a local ASC or BLF file. It shows priority, the reserved bit, data page, PF, PS and source address from the 29-bit identifier, and normalizes the PGN for PDU1 or PDU2. It has no J1939DA; an unknown PGN is shown as its number and raw bytes. This is not a conformance claim.',
    '支持经典 TP.BAM 重组，以及日志中已经出现的 RTS 数据帧的被动重组；本页不发送 CTS 或任何帧。ISO 11783 ETP、J1939-22 CAN FD 和标准帧不作为解码成功。':'Classic TP.BAM is reassembled, and RTS data frames already present in a log are observed passively. This page sends no CTS and no other frame. ISO 11783 ETP, J1939-22 CAN FD and standard frames are not treated as decoded.',
    '选择经典 ASC 日志':'Choose a classic ASC log','文件留在浏览器里，不会上传。':'The file stays in this browser and is not uploaded.','按时间排序的事件':'Events in time order','按时间排序的帧和传输载荷':'Frames and transport payloads in time order','观察项':'Observations','本地处理':'Processed locally','CANAnalysis · GB/T 27930—2015 离线分析':'CANAnalysis · GB/T 27930-2015 offline analysis','CANAnalysis · SAE J1939-21 基础离线分析':'CANAnalysis · SAE J1939-21 basic offline analysis','目的或组扩展':'Destination or group extension',
    '未加载':'Not loaded','加载DBC文件':'Load DBC File','加载ASC文件':'Load ASC File','加载 DBC 文件':'Load DBC File','加载 ASC 文件':'Load ASC File','三步开始分析':'Three Steps to Start','① 加载 DBC 文件 → ② 加载 ASC 或 BLF 日志 → ③ 选择信号并生成曲线':'① Load a DBC file → ② Load an ASC or BLF log → ③ Select signals and generate charts','支持把文件直接拖入窗口 · 文件仅在当前浏览器本地处理':'Drop files directly into the window · Files are processed only in this browser','ASC 数据源':'ASC data source','信号选择':'Signal Selection','搜索信号名 / 报文名…':'Search signal / message name…',
    '共':'Total','个，已选':'selected','个，':'items,','=有数据':'=has data','滚轮在':'Wheel over','底部横轴':'bottom X-axis','纵轴':'Y-axis','=缩放横轴 · 滚轮在':'=zoom X · wheel over','=缩放纵轴 · 滚轮在曲线区=上下滚动':'=zoom Y · wheel over charts=scroll vertically',
    '报文分析':'Message Analysis','生成曲线':'Generate Charts','可选信号':'Available Signals','筛除无数据信号':'Hide Signals Without Data','全选':'Select All','已选信号':'Selected Signals','清空无数据信号':'Remove Signals Without Data','清空':'Clear',
    '请先加载 DBC 文件':'Load a DBC file first','请先加载DBC文件':'Load a DBC file first','勾选左侧信号后自动出现在此':'Selected signals appear here automatically','勾选左侧信号后显示在此':'Selected signals appear here','无匹配信号':'No matching signals','没有匹配的信号':'No matching signals',
    '切换为CANalyzer风格':'Switch to CANalyzer Style','切换为默认风格':'Switch to Default Style','切换曲线显示区域与信号名称列表的样式':'Switch chart and signal-list style','加载 DBC 与 ASC 文件后，选择信号并生成曲线':'Load DBC and ASC files, select signals, then generate charts',
    '当前曲线 min':'Current chart min','当前曲线 max':'Current chart max','当前曲线 Y 轴最小值':'Current chart Y-axis minimum','当前曲线 Y 轴最大值':'Current chart Y-axis maximum','X轴自适应':'Fit X-axis','Y轴自适应':'Fit Y-axis','圆点':'Points','全屏显示曲线':'View charts fullscreen','退出全屏':'Exit fullscreen',
    '解析中…':'Parsing…','处理中…':'Processing…','取消':'Cancel','已运行 30 秒，是否继续？':'This task has run for 30 seconds. Continue?','继续':'Continue','已取消当前动作':'Current action cancelled','信号选择已变化，请重新生成曲线':'Signal selection changed. Generate charts again.',
    '报文统计':'Message Statistics','1. 帧间隔（时间差）统计':'1. Frame Interval Statistics','报文名称':'Message Name','总帧数':'Total Frames','平均帧间隔/ms':'Average Interval / ms','最小帧间隔/ms':'Minimum Interval / ms','最大帧间隔/ms':'Maximum Interval / ms','当前数据源没有可统计的报文':'No messages are available for statistics in the current data source.',
    '报文总数':'Total frames','不同ID数':'Unique IDs','平均报文率':'Average rate','数据源':'Data source','时间范围':'Time range','未知ID(DBC未定义)':'Unknown IDs (not in DBC)','✓ 未检测到明显异常':'✓ No obvious issues detected','无数据':'No data','远程帧':'Remote frame','拖动排序':'Drag to reorder',
    '文件本地处理':'Files stay local','换一种格式，':'Change the format,','继续分析。':'keep analyzing.','01 — 源文件 · 02 — 格式转换 · 03 — 信号 CSV':'01 — Source Files · 02 — Format Conversion · 03 — Signal CSV',
    '日志格式转换':'Log Format Conversion','选择源文件':'Select Source Files','选择或拖入一个或多个 CAN 日志':'Select or drop one or more CAN logs','支持 ASC、LOG、TRC、BLF、TXT、MF4、MDF 等七种日志格式 · 可混合选择不同格式':'Supports seven log formats: ASC, LOG, TRC, BLF, TXT, MF4 and MDF · Mixed formats allowed','选择日志文件':'Choose Log Files',
    '文本编码与时间设置':'Text Encoding & Time Settings','文本文件编码':'Text file encoding','UTF-8（默认）':'UTF-8 (default)','GBK / GB18030（中文旧日志）':'GBK / GB18030 (legacy Chinese logs)','周立功 TXT 时间单位':'ZLG TXT time unit','按表头识别':'Detect from header','秒 (s)':'Seconds (s)','毫秒 (ms)':'Milliseconds (ms)','微秒 (µs)':'Microseconds (µs)','0.1 毫秒 / 计数':'0.1 ms / count','UTF-16 文件根据 BOM 自动识别。TXT“时间标识”默认按 0.1 毫秒计数，其余时间列按秒；请核对设备导出设置。':'UTF-16 is detected from the BOM. TXT time markers default to 0.1 ms per count; other time columns use seconds. Verify the export settings of your device.',
    '点击展开':'Expand','点击收起':'Collapse','统一转换为 ASC、LOG、TRC、BLF、TXT、MF4 或 MDF':'Convert all files to ASC, LOG, TRC, BLF, TXT, MF4 or MDF','选择目标转换格式':'Choose target format','目标转换格式':'Target format','推荐':'Recommended','经典 CAN':'Classic CAN','二进制日志':'Binary log','文本表格':'Text table',
    '通用文本日志，保留时间、ID、通道与原始数据，适合导入 CAN 报文解析工具。':'Universal text log preserving time, ID, channel and raw data for CAN analysis tools.','支持经典 CAN、CAN FD 和远程帧':'Supports Classic CAN, CAN FD and remote frames','支持经典 CAN 和远程帧':'Supports Classic CAN and remote frames','转换所选文件':'Convert Selected Files','将首帧时间归零，保留帧间时间差':'Set first frame time to zero while preserving intervals','所有文件统一转换为目标格式；源格式与目标格式一致的文件会自动忽略。':'All files are converted to the target format; files already in that format are skipped.',
    '转换为 CSV 文件':'Convert to CSV','选择信号并按固定时间间隔导出宽表':'Select signals and export a wide table at fixed intervals','选择 DBC 文件':'Choose DBC File','未选择 DBC':'No DBC selected','选择信号值':'Select Signals','搜索信号名 / 报文名…':'Search signal / message name…','全选当前结果':'Select All Results','确定时间间隔':'Set Time Interval','开始转换':'Start Conversion','转换为 CSV':'Convert to CSV','每个所选日志分别生成一个 CSV。列顺序为：序号、时间、所选信号；每个固定时间点使用此前最近一次报文值，尚未出现的信号留空。':'Each selected log produces one CSV. Columns are index, time and selected signals. Each interval uses the most recent value; signals not yet seen remain blank.',
    '文件不会上传到服务器。支持文件访问权限的浏览器会在转换前确认保存位置；其他浏览器转换后逐个提供下载。':'Files are never uploaded. Browsers with file-access support confirm the save location before conversion; other browsers provide downloads afterward.','转换进度':'Conversion progress','转换完成':'Conversion Complete','下载转换文件 ↓':'Download Converted File ↓','前 8 帧预览':'First 8 Frames','首个结果的前 8 帧预览':'First 8 Frames of the First Result','首个结果的前 8 行 CSV 预览':'First 8 CSV Rows of the First Result','时间 / s':'Time / s','通道':'Channel','方向':'Direction','类型':'Type','数据 / hex':'Data / hex',
    '格式与兼容范围说明':'Formats & Compatibility Guide','转换的是原始 CAN 数据帧与远程帧。各工具的专有事件、注释和触发信息不在转换范围内。':'Conversion covers raw CAN data and remote frames. Tool-specific events, comments and trigger metadata are not converted.','格式':'Format','设备':'Device','说明':'Description','经典 CAN / CAN FD 文本日志':'Classic CAN / CAN FD text log','经典 CAN，ABSOLUTE / SYSTEM 时间模式':'Classic CAN, ABSOLUTE / SYSTEM time modes','1.0、1.1、1.3、2.0、2.1，经典 CAN / CAN FD':'1.0, 1.1, 1.3, 2.0 and 2.1; Classic CAN / CAN FD','未压缩 / zlib 日志容器，经典 CAN / CAN FD':'Uncompressed / zlib log container, Classic CAN / CAN FD','周立功':'ZLG','含表头的 CANTest / ZCAN 表格；支持选择编码与时间单位':'CANTest / ZCAN table with header; configurable encoding and time unit','4.00–4.11 原始 CAN 帧；未压缩、Deflate、转置 Deflate':'4.00–4.11 raw CAN frames; uncompressed, Deflate and transposed Deflate','3.x 中带 CAN_DataFrame 字段的原始帧':'3.x raw frames with CAN_DataFrame fields','DBC 信号':'DBC Signals','DBC + 上述任一 CAN 日志，100–1000 ms 固定间隔导出信号宽表':'DBC plus any supported CAN log; exports a signal wide table at fixed 100–1000 ms intervals',
    '关于 MDF/MF4：':'About MDF/MF4:','只有解码信号（例如电压、温度）而没有原始 CAN ID 和 DataBytes 的文件，无法反向还原 CAN 报文。加密文件、MDF 4.20+ 的新布局及 ZSTD/LZ4 压缩暂不支持。':'Files containing only decoded signals without raw CAN IDs and DataBytes cannot be reconstructed. Encrypted files, MDF 4.20+ layouts and ZSTD/LZ4 compression are not supported.','数据与时间：':'Data & Time:','保留日志内时间轴；LOG 按 0.1 ms、TRC 按 1 µs 四舍五入，发生精度变化时显示提示。绝对采集日期、附件与触发元数据不迁移。MDF 通道按 python-can 的零起始 BusChannel 与页面的一起始通道互换。':'The log timeline is preserved. LOG rounds to 0.1 ms and TRC to 1 µs, with warnings for precision changes. Absolute acquisition dates, attachments and trigger metadata are not migrated. MDF channels map between python-can zero-based BusChannel values and the page’s one-based channels.','不支持的记录：':'Unsupported Records:','错误帧、无效数据或无法无损保存的 CAN FD 会停止转换并提示；不会直接截断为 8 字节。周立功 TXT 不同软件版本的列结构可能不同，表头不匹配时会显示原因。':'Error frames, invalid data or CAN FD that cannot be saved losslessly stop conversion with an explanation; data is never silently truncated to 8 bytes. ZLG TXT column layouts vary by version, and header mismatches are reported.','CANAnalysis · 格式转换':'CANAnalysis · Format Conversion',
    '纯前端 · 本地分析':'Browser-only · Local analysis','让 CAN 报文':'Make CAN data','更容易看懂':'easier to understand','让 CAN 报文更容易看懂':'Make CAN data easier to understand',
    '评论与站务留言':'Comments and site notes','最新评论':'Latest comments','友善交流，尊重彼此':'Be kind and respect each other','加载更多':'Load more','发表评论':'Write a comment','登录评论区':'Sign in to comment','登录':'Sign in','注册':'Register','邮箱':'Email','密码':'Password','昵称':'Display name','我已阅读':'I have read the ','隐私政策':'Privacy Policy','，并单独同意将账号、评论与附件交由 Cloudflare 在境外处理。':', and I separately agree that the account, comments and attachments may be processed by Cloudflare outside China.','注册并验证邮箱':'Register and verify email','没有收到验证邮件':'Didn’t receive the verification email','注册邮箱':'Registration email','重新发送验证邮件':'Resend verification email','忘记密码':'Forgot password','账号邮箱':'Account email','发送重置邮件':'Send reset email','设置新密码':'Set a new password','新密码':'New password','保存新密码':'Save new password','请求失败，请稍后重试':'The request failed. Please try again.','留下评论':'Leave a comment','账号设置':'Account settings','内容':'Comment','附件（最多 3 个，每个不超过 10MB）':'Attachments (up to 3 files, 10MB each)','发布评论':'Post comment','返回评论':'Back to comments','当前账号':'Current account','个性签名':'Bio','头像（JPG、PNG 或 WebP，不超过 2MB）':'Avatar (JPG, PNG or WebP, up to 2MB)','保存个人资料':'Save profile','当前密码':'Current password','修改密码':'Change password','下载我的数据':'Download my data','退出登录':'Sign out','注销账号并删除个人资料':'Delete account and personal data','用户协议':'Terms of Use','社区规则':'Community guidelines','功能介绍':'Features','分享建议、使用体验或需要协助的问题':'Share a suggestion, an experience, or a question','社区政策':'Community policies','选择一个或多个日志文件':'Choose one or more log files','CANAnalysis 是一款面向测试与工程人员的浏览器工具。加载 DBC 与 ASC 文件后，即可完成信号解码、曲线查看和报文统计，不需要安装软件，也不依赖后端服务。':'CANAnalysis is a browser tool for testing and engineering teams. Load DBC and ASC files to decode signals, inspect charts and analyze messages—without installing software or relying on a backend.','支持本站':'Support This Site','CAN 信号曲线示意图':'CAN signal chart illustration',
    '从原始报文到可读结果':'From Raw Frames to Readable Results','工具围绕日常 CAN 测试场景设计，尽量让文件加载、信号筛选、曲线观察和异常定位保持在同一个工作区中。':'Designed for everyday CAN testing, the tool keeps file loading, signal filtering, chart inspection and issue detection in one workspace.','DBC 与大型 ASC 解析':'DBC & Large ASC Parsing','识别报文、信号、单位和数值定义，并以分片方式处理大型 ASC 日志，降低移动设备读取文件时的内存压力。':'Recognizes messages, signals, units and value definitions while processing large ASC logs in chunks to reduce memory pressure on mobile devices.','信号筛选与曲线查看':'Signal Filtering & Charts','按名称或报文搜索信号，生成同步时间轴曲线，支持缩放、自适应范围、实时值观察和多种列表风格。':'Search signals by name or message, generate synchronized timeline charts, zoom and fit ranges, inspect live values and switch list styles.','报文统计与异常提示':'Message Statistics & Issue Hints','按 CAN ID 汇总帧数与帧间隔，结合 DBC 检查未知报文、信号越界、长时间恒定及疑似丢帧等现象。':'Summarizes frame counts and intervals by CAN ID, then uses the DBC to flag unknown messages, out-of-range signals, stuck values and suspected dropped frames.','手机与电脑均可使用':'Works on Phones and Computers','响应式界面适配 iPhone 横竖屏、平板和桌面浏览器，现场测试与办公分析可以使用同一套工具。':'The responsive interface supports iPhone portrait and landscape, tablets and desktop browsers for both field testing and office analysis.',
    '文件留在你的设备中':'Your Files Stay on Your Device','DBC 与 ASC 的读取、解析和绘图均在当前浏览器本地完成，本站不会主动上传你的 CAN 数据文件。':'DBC and ASC reading, parsing and charting happen locally in your browser. This site does not upload your CAN data files.','支持这个小工具':'Support This Tool','如果它帮你节省了排查时间，可以自愿支持后续维护。支持与否不会影响任何功能的使用。':'If this tool saves you troubleshooting time, you may support its continued maintenance. Every feature remains available either way.','如在使用过程中遇到问题，或有功能建议与其他需求，欢迎发送邮件联系：':'If you encounter a problem or have a feature request, please contact:','海洋伙伴':'Ocean Friends','移动鼠标，附近的动物会慢慢靠近你':'Move the pointer and nearby animals will gently follow','微信':'WeChat Pay','微信扫一扫支持':'Scan with WeChat','微信二维码预留位':'WeChat QR Placeholder','支付宝':'Alipay','支付宝扫一扫支持':'Scan with Alipay','支付宝二维码预留位':'Alipay QR Placeholder','建议使用清晰的正方形二维码图片':'Use a clear square QR-code image','请在付款前核对收款方信息。二维码图片将在后续版本中补充。':'Verify the recipient before paying. QR-code images will be added in a future release.','请在付款前核对收款方信息。':'Verify the recipient before paying.','微信收款二维码':'WeChat payment QR code','支付宝收款二维码':'Alipay payment QR code','为更高效的 CAN 数据排查而设计':'Designed for more efficient CAN data troubleshooting','返回 CANAnalysis 首页':'Return to CANAnalysis home','微信收款二维码图片预留位置':'Reserved location for WeChat payment QR code','支付宝收款二维码图片预留位置':'Reserved location for Alipay payment QR code',
    '选择适合你的':'Choose the right','CAN 数据工具':'CAN data tool','从设备实时连接到离线日志分析，选择与你当前任务最匹配的入口。':'From live hardware connections to offline log analysis, choose the entry that best matches your task.','本站全部页面':'All site pages','数据优先在本地处理':'Data is processed locally first','可使用':'Available','开发中':'In development','进入在线连接':'Open Online Connection','进入离线解析':'Open Offline Analysis','进入格式转换':'Open Format Conversion','了解本站':'About This Site','暂未开放':'Not available yet','连接 PCAN、周立功或 Vector 设备，配置通道和波特率，安全地实时接收 CAN 报文。':'Connect PCAN, ZLG or Vector hardware, configure channels and bitrates, and safely receive CAN frames in real time.','加载 DBC 与 ASC 日志，选择信号、生成同步曲线，并进行报文统计和异常检查。':'Load DBC and ASC logs, select signals, generate synchronized charts, and inspect message statistics and anomalies.','在 ASC、LOG、TRC、BLF、TXT、MF4、MDF 之间转换，并导出 DBC 信号 CSV。':'Convert between ASC, LOG, TRC, BLF, TXT, MF4 and MDF, and export DBC signals to CSV.','面向充电通信场景的 GB/T 27930 报文识别、流程整理与异常辅助分析。':'Identify GB/T 27930 charging messages, organize communication flows and assist anomaly analysis.','面向 SAE J1939-21 网络的 PGN 与 TP 多包观察。没有 J1939DA，未知 PGN 只保留编号。':'Observe PGNs and TP multipackets on an SAE J1939-21 network. There is no J1939DA, so an unknown PGN stays a number.','整理 CAN 总线、DBC、日志格式与常用工程工具的参考资源。':'Reference resources for CAN buses, DBC files, log formats and common engineering tools.','了解 CANAnalysis 的功能定位、本地数据处理原则以及后续维护计划。':'Learn about CANAnalysis, its local-data principles and future maintenance plans.','CANAnalysis · CAN 数据分析工作区':'CANAnalysis · CAN Data Workspace','CANAnalysis 首页':'CANAnalysis Home','CANAnalysis 提供在线 CAN 设备连接、离线报文解析、日志格式转换和 DBC 信号导出等工具。':'CANAnalysis provides live CAN hardware connections, offline message analysis, log conversion and DBC signal export.','根据实际需求选择在线连接、离线报文解析或日志格式转换。':'Choose online connection, offline message analysis or log conversion for your task.','在线连接 CAN 设备':'Connect to CAN Hardware','通过本机连接服务读取 CAN 总线，数据只在当前电脑与浏览器之间流转。':'Read the CAN bus through the local bridge. Data stays between this computer and browser.','本机连接服务':'Local Bridge','未检测':'Not detected','检测中…':'Checking…','检测服务':'Check Bridge','设备配置':'Device Configuration','设备型号':'Device Model','设备序号':'Device Index','通道号':'Channel','总线类型':'Bus Type','经典 CAN':'Classic CAN','CAN FD':'CAN FD','仲裁波特率':'Nominal Bitrate','数据波特率':'Data Bitrate','只接收（安全模式）':'Receive only (safe mode)','连接设备':'Connect Device','断开连接':'Disconnect','实时状态':'Live Status','等待连接本机服务':'Waiting for the local bridge','接收帧数':'Received Frames','错误数':'Errors','丢帧数':'Dropped Frames','实时报文':'Live Frames','清空列表':'Clear List','时间':'Time','CAN ID':'CAN ID','长度':'Length','数据':'Data','方向':'Direction','尚未收到报文':'No frames received','需要先在 Windows 电脑上安装并启动 CANAnalysis 本机连接服务。首版仅接收报文，不会向 CAN 总线发送数据。':'Install and start the CANAnalysis local bridge on Windows first. This release only receives frames and never transmits to the CAN bus.','连接服务已就绪':'Local bridge is ready','无法连接本机服务，请确认服务已经启动。':'Cannot reach the local bridge. Make sure it is running.','正在连接设备…':'Connecting to device…','设备已连接':'Device connected','设备已断开':'Device disconnected','连接失败':'Connection failed','刷新设备':'Refresh Devices','周立功 USBCAN-I':'ZLG USBCAN-I','周立功 USBCAN-II':'ZLG USBCAN-II','周立功 USBCANFD':'ZLG USBCANFD','CANAnalysis · 本地连接 · 数据不上传':'CANAnalysis · Local bridge · No data upload','页面还未完成开发，不急不急～':'This page is still under development.','发布':'Released','GitHub 提交号':'GitHub commit','Cloudflare 生产部署完成时间':'Cloudflare production deployment time','代码提交时间（部署记录不可用时的回退值）':'Commit time (fallback when deployment data is unavailable)','（站点版本清单）':'(site version manifest)'
  }));

  const patterns = [
    [/^(\d+) 个文件已选择$/, '$1 files selected'],
    [/^已选 (\d+) 个$/, '$1 selected'],
    [/^(.*) · (\d+) 个信号$/, '$1 · $2 signals'],
    [/^(\d+) 个信号$/, '$1 signals'],
    [/^(\d+) 个文件 · ([\d,]+) 帧 · ([\d,]+) 行 · (\d+) 个信号 · (\d+) ms$/, '$1 files · $2 frames · $3 rows · $4 signals · $5 ms'],
    [/^(\d+) 个文件转换完成 · ([\d,]+) 帧(?: · 忽略 (\d+) 个同格式文件)?$/, (_,files,frames,skipped)=>`${files} files converted · ${frames} frames${skipped?` · ${skipped} same-format files skipped`:''}`],
    [/^正在转换第 (\d+)\/(\d+) 个：(.*) → (.*)…$/, 'Converting $1/$2: $3 → $4…'],
    [/^第 (\d+)\/(\d+) 个文件已转换 ([\d,]+) 帧…$/, 'File $1/$2: $3 frames converted…'],
    [/^下载 (.+)$/, 'Download $1'],
    [/^已按原文件所在位置保存为 (.+)$/, 'Saved beside the source file as $1'],
    [/^DBC 解析失败：(.*)$/, 'DBC parsing failed: $1'],
    [/^(.*)发布$/, 'Released $1'],
    [/^(.*) · 识别中…$/, '$1 · Detecting…'],
    [/^(.*) · 大文件建议在电脑上转换$/, '$1 · Large files are best converted on a computer'],
    [/^(.*) · 可请求保存到原目录$/, '$1 · Can request saving beside the source file'],
    [/^(.*) · 转换后提供下载$/, '$1 · Download available after conversion'],
    [/^(.*) · 超过 53 位整数精度$/, '$1 · Exceeds 53-bit integer precision'],
    [/^第 (\d+) 行：(.*)$/, 'Line $1: $2'],
    [/^检测到 (\d+) 项分析结果：$/, '$1 analysis findings detected:'],
    [/^已选择 (\d+) 个信号，已渲染 (\d+) 条曲线$/, '$1 signals selected, $2 charts rendered'],
    [/^(\d+) 信号$/, '$1 signals'],
    [/^未知报文出现 (.*) 次（DBC 中未定义，无法解析信号）$/, 'Unknown message appeared $1 times (not defined in the DBC)'],
    [/^信号无数据：报文 (.*) 在 ASC 中未出现$/, 'No signal data: message $1 does not appear in the ASC log'],
    [/^信号长度为 (\d+) 位，超过浏览器可精确绘制的 53 位整数范围，已跳过以避免显示错误数值$/, 'Signal length is $1 bits, beyond the browser’s exact 53-bit integer range; skipped to avoid incorrect values'],
    [/^信号位定义超出 ASC 实际帧长度（(\d+) 字节），已跳过以避免用零补齐产生错误波形$/, 'Signal definition exceeds the ASC frame length ($1 bytes); skipped to avoid an incorrect zero-padded chart'],
    [/^当前曲线 (.*)$/, 'Current chart $1'],
    [/^会话 (\d+)\/(\d+)$/, 'Session $1/$2'],
    [/^会话 (\d+)$/, 'Session $1'],
    [/^已跳过 ([\d.]+) s 空白$/, 'Skipped $1 s of idle time'],
    [/^识别到 (\d+) 帧 CAN FD，没有静默丢弃。也可先到格式转换页。$/, 'Recognized $1 CAN FD frames instead of dropping them silently. Format conversion is also available.'],
    [/^识别到 (\d+) 行 CAN FD，不作为 27930 解码成功。也可先到格式转换页。$/, 'Recognized $1 CAN FD lines. They are not treated as decoded GB/T 27930 frames. Format conversion is also available.'],
    [/^识别到 (\d+) 行 CAN FD，不作为 J1939-21 解码成功。$/, 'Recognized $1 CAN FD lines. They are not treated as decoded J1939-21 frames.'],
    [/^(.*) · 仅在当前浏览器解析$/, '$1 · parsed only in this browser']
  ];
  const fragments = new Map(Object.entries({
    '全部转换完成。':'All conversions completed.','已取消，原文件未改动。':'Cancelled; source files were not changed.','已取消':'Cancelled','原目录写入失败，已改为提供下载。':'Writing beside the source failed; download is available instead.','当前浏览器无法访问原文件目录，转换结果可通过下方按钮下载。':'This browser cannot access the source folder; download the result below.','未确认保存位置，转换结果可通过下方按钮下载。':'No save location was confirmed; download the result below.','无法取得原目录写入权限，转换结果可通过下方按钮下载。':'Permission to write beside the source was not granted; download the result below.','所选文件格式与目标格式一致，已忽略，无需转换':'The selected file already uses the target format and was skipped.','所选文件格式均与目标格式一致，已全部忽略，无需转换':'All selected files already use the target format and were skipped.','支持经典 CAN、CAN FD 和远程帧':'Supports Classic CAN, CAN FD and remote frames','支持经典 CAN 和远程帧':'Supports Classic CAN and remote frames','；中文旧日志可尝试 GBK / GB18030 编码。':'; try GBK / GB18030 for legacy Chinese logs.','远程帧':'Remote frame','数据帧':'Data frame','标准帧':'Standard frame','扩展帧':'Extended frame','[无数据]':'[No data]','[数据长度不足]':'[Insufficient data length]','[>53位暂不绘制]':'[>53 bits: not charted]','[缺少复用开关]':'[Missing multiplexor]','DBC未定义':'Not defined in DBC','名称+[无数据]':'Name + [No data]','当前曲线':'Current chart','最小化':'Minimize','风格':'Style','GitHub 提交号':'GitHub commit','（站点版本清单）':' (site version manifest)'
  }));

  function translate(source) {
    if (!source || !/[\u3400-\u9fff]/.test(source)) return source;
    if (exact.has(source)) return exact.get(source);
    for (const [pattern, replacement] of patterns) if (pattern.test(source)) return source.replace(pattern, replacement);
    let result = source;
    for (const [from, to] of [...fragments].sort((a,b)=>b[0].length-a[0].length)) result = result.split(from).join(to);
    return result;
  }

  const textOriginal = new WeakMap(), textApplied = new WeakMap();
  const attrOriginal = new WeakMap(), attrApplied = new WeakMap();
  const watchedAttributes = ['aria-label','placeholder','title','content'];
  let language = localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh';
  let skin = localStorage.getItem(SKIN_KEY) || 'default';
  let titleOriginal = document.title;

  function translatedWhitespace(value) {
    const match = value.match(/^(\s*)([\s\S]*?)(\s*)$/);const core=match[2];
    return match[1] + (language === 'en' ? translate(core) : core) + match[3];
  }
  function applyText(node, refreshOriginal=false) {
    if (!node.parentElement || ['SCRIPT','STYLE','TEMPLATE'].includes(node.parentElement.tagName)) return;
    if (node.parentElement.closest('[data-no-i18n]')) return;
    if (!textOriginal.has(node) || refreshOriginal) textOriginal.set(node,node.nodeValue);
    const source=textOriginal.get(node), value=language==='en'?translatedWhitespace(source):source;
    textApplied.set(node,value);if(node.nodeValue!==value)node.nodeValue=value;
  }
  function attributeMaps(node) {
    if(!attrOriginal.has(node))attrOriginal.set(node,new Map());
    if(!attrApplied.has(node))attrApplied.set(node,new Map());
    return [attrOriginal.get(node),attrApplied.get(node)];
  }
  function applyAttribute(node,name,refreshOriginal=false){
    if(!node.hasAttribute?.(name)||node.closest?.('[data-no-i18n]'))return;const [originals,applied]=attributeMaps(node);
    if(!originals.has(name)||refreshOriginal)originals.set(name,node.getAttribute(name));
    const source=originals.get(name),value=language==='en'?translate(source):source;applied.set(name,value);
    if(node.getAttribute(name)!==value)node.setAttribute(name,value);
  }
  function applyTree(root) {
    if(root.nodeType===Node.TEXT_NODE){applyText(root);return;}
    if(root.nodeType!==Node.ELEMENT_NODE&&root!==document)return;
    if(root.nodeType===Node.ELEMENT_NODE)for(const name of watchedAttributes)applyAttribute(root,name);
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
    while(walker.nextNode())walker.currentNode.nodeType===Node.TEXT_NODE?applyText(walker.currentNode):watchedAttributes.forEach(name=>applyAttribute(walker.currentNode,name));
  }
  function addSwitcher() {
    const nav=document.getElementById('topNav');if(!nav||document.getElementById('siteLanguage'))return;
    const wrap=document.createElement('div');wrap.className='language-switcher';wrap.dataset.noI18n='true';
    const skinControl=document.createElement('span');skinControl.className='skin-control';
    const skinFace=document.createElement('span');skinFace.className='skin-face';skinFace.setAttribute('aria-hidden','true');skinFace.textContent='默认风格';
    const skinSelect=document.createElement('select');skinSelect.id='siteSkin';skinSelect.setAttribute('aria-label','皮肤选择');
    skinSelect.append(new Option('默认风格','default'),new Option('深色模式','dark'),new Option('亮白模式','light'));skinSelect.addEventListener('change',()=>setSkin(skinSelect.value));skinControl.append(skinFace,skinSelect);
    const toggle=document.createElement('span');toggle.className='language-toggle';toggle.setAttribute('aria-hidden','true');
    const control=document.createElement('span');control.className='language-control';
    const face=document.createElement('span');face.className='language-face';face.setAttribute('aria-hidden','true');face.textContent='Language';
    const select=document.createElement('select');select.id='siteLanguage';select.setAttribute('aria-label','Language');
    select.append(new Option('中文','zh'),new Option('English','en'));select.value=language;
    select.addEventListener('change',()=>setLanguage(select.value));
    control.append(face,select);wrap.append(skinControl,toggle,control);nav.appendChild(wrap);
  }
  function updateSwitcher() {
    const select=document.getElementById('siteLanguage');if(!select)return;
    select.value=language;
    const skinSelect=document.getElementById('siteSkin');if(skinSelect){const skinLabels=language==='en'?{default:'Default Style',dark:'Dark Mode',light:'Light Mode'}:{default:'默认风格',dark:'深色模式',light:'亮白模式'};skinSelect.options[0].textContent=skinLabels.default;skinSelect.options[1].textContent=skinLabels.dark;skinSelect.options[2].textContent=skinLabels.light;skinSelect.value=skin;skinSelect.closest('.skin-control')?.querySelector('.skin-face')?.replaceChildren(skinLabels[skin]);skinSelect.setAttribute('aria-label',language==='en'?'Skin selector':'皮肤选择');}
  }
  function setSkin(next,{persist=true}={}) {
    skin=['dark','light'].includes(next)?next:'default';if(persist)localStorage.setItem(SKIN_KEY,skin);
    document.documentElement.classList.add('skin-switching');
    document.documentElement.dataset.skin=skin;updateSwitcher();document.dispatchEvent(new CustomEvent('siteskinchange',{detail:{skin}}));
    requestAnimationFrame(()=>requestAnimationFrame(()=>document.documentElement.classList.remove('skin-switching')));
  }
  function setLanguage(next,{persist=true}={}) {
    language=next==='en'?'en':'zh';if(persist)localStorage.setItem(STORAGE_KEY,language);
    document.documentElement.lang=language==='en'?'en':'zh-CN';
    document.title=language==='en'?translate(titleOriginal):titleOriginal;
    applyTree(document);
    updateSwitcher();
    window.dispatchEvent(new CustomEvent('site-language-change',{detail:{language}}));
  }
  const observer=new MutationObserver(records=>{
    for(const record of records){
      if(record.type==='childList')for(const node of record.addedNodes)applyTree(node);
      else if(record.type==='characterData'){
        if(record.target.nodeValue===textApplied.get(record.target))continue;applyText(record.target,true);
      }else if(record.type==='attributes'){
        const [,applied]=attributeMaps(record.target);if(record.target.getAttribute(record.attributeName)===applied.get(record.attributeName))continue;applyAttribute(record.target,record.attributeName,true);
      }
    }
  });
  function initialize(){addSwitcher();setSkin(skin,{persist:false});setLanguage(language,{persist:false});observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:watchedAttributes});}
  window.__siteI18n={get language(){return language;},get skin(){return skin;},t:value=>language==='en'?translate(value):value,setLanguage,setSkin};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initialize,{once:true});else initialize();
})();
