export interface Topic {
  purpose: string;
  aliases: string[];
  parts?: [string[], string[]];
  context?: string[];
  details?: string[][];
  alternatives?: string[];
  directional?: true;
}

const images = ['图片', '照片', '相片', '图像', '图档', 'image', 'images', 'photo', 'photos', 'picture', 'pictures', 'png', 'jpg', 'jpeg', 'webp'];
const compress = ['压缩', '压小', '变小', '减小', '减少', '缩小', '瘦身', 'compress', 'compression', 'compressor', 'reduce size', 'reduce the size'];
const sizeContext = ['文件', '体积', '大小', '太大', '过大', '有点大', '太占空间', 'file', 'size', 'too', 'big', 'large', 'is', 'it'];
const edit = ['编辑', '修改', '美化', 'edit', 'editing', 'editor'];
const merge = ['合并', '合成', '拼成', '拼接', '合到', '合在', '并成', '合为', 'merge', 'merger', 'combine', 'join'];
const compare = ['对比', '比较', '比对', '差异', '区别', '不同', '不一样', 'diff', 'difference', 'compare', 'comparison'];
const writing = ['文本', '文章', '文字', '两段话', '两段字', 'text', 'texts', 'word', 'words', 'document', 'documents'];
const currencies = ['人民币', '美元', '美金', '欧元', '日元', '日币', '英镑', '港币', '港元', '韩元', '台币', '澳元', '加元', '泰铢', 'cny', 'usd', 'eur', 'jpy', 'hkd', 'gbp'];
const measures = ['公里', '千米', '米', '厘米', '毫米', '英寸', '英尺', '英里', '海里', '平方', '公顷', '千克', '公斤', '克', '斤', '磅', '盎司', '毫升', '公升', '加仑', '华氏度', '摄氏度', '华氏', '摄氏', 'inches', 'miles', 'kilometers', 'pounds', 'kg'];
const conversion = ['换算', '换成', '换', '转为', '转换', '转成', '转', '等于', '多少', 'convert', 'to'];
const cities = [
  ['北京', 'beijing'], ['上海', 'shanghai'], ['广州', 'guangzhou'], ['深圳', 'shenzhen'], ['成都', 'chengdu'],
  ['武汉', 'wuhan'], ['杭州', 'hangzhou'], ['重庆', 'chongqing'], ['南京', 'nanjing'], ['香港', 'hong kong'],
  ['台北', 'taipei'], ['东京', 'tokyo'], ['首尔', 'seoul'], ['新加坡', 'singapore'], ['伦敦', 'london'],
  ['巴黎', 'paris'], ['纽约', 'new york'], ['悉尼', 'sydney']
];
const appliances = [
  ['电热水壶', '电水壶', '烧水壶', '水壶', 'kettle'], ['咖啡机', 'coffee maker', 'coffee machine'],
  ['烤箱', 'oven'], ['微波炉', 'microwave'], ['冰箱', 'fridge', 'refrigerator'], ['洗衣机', 'washing machine'],
  ['空调', 'air conditioner'], ['空气炸锅', 'air fryer']
];
const forecastContext = ['今天', '昨天', '明天', '今日', '实时', '当地', '好不好', '情况', '预报', 'today', 'tomorrow'];
const readAloud = ['朗读', '读出', '读给', '念出', '念给', '读一读', '转语音', '转成语音', 'read aloud'];

// 只登记能直接操作的 HTTPS 页面。域名相同的说明页或下载页不能据此推断在线能力。
export const onlineTools = new Map([
  ['https://excalidraw.com/', 'flowchart editor'],
  ['https://app.diagrams.net/', 'flowchart editor'],
  ['https://translate.google.com/', 'translator english chinese'],
  ['https://www.deepl.com/zh/translator', 'translator english chinese'],
  ['https://www.speedtest.net/', 'speed test'],
  ['https://wordcounter.net/', 'word counter english'],
  ['https://www.desmos.com/calculator', 'graphing calculator'],
  ['https://tinypng.com/', 'image compressor'],
  ['https://squoosh.app/', 'image compressor'],
  ['https://monkeytype.com/', 'typing test'],
  ['https://pubchem.ncbi.nlm.nih.gov/periodic-table/', 'periodic table'],
  ['https://bitwarden.com/password-generator/', 'password generator'],
  ['https://www.unitconverters.net/', 'unit converter'],
  ['https://www.iloveimg.com/compress-image', 'image compressor']
]);

// aliases 是明确叫法，parts 允许对象和操作分开出现。一个宽泛词不能单独证明网页用途。
export const topics: Topic[] = [
  { purpose: '移除图片背景', context: ['照片', '图片', '图像', '图', '照片上', '图片上'], aliases: ['抠图', '去背景', '移除背景', '去掉背景', '去除背景', '背景移除', '背景去除', 'remove background', 'background removal', 'background remover', 'rembg', 'remove.bg'], parts: [['背景', 'background'], ['去掉', '去除', '移除', '删掉', '删除', 'remove', 'remover', 'removal']], alternatives: ['image cutout', 'transparent background'] },
  { purpose: '压缩图片', context: sizeContext, aliases: ['图片压缩', '压缩图片', '照片压缩', 'image compression', 'compress image', 'image compressor', 'tinypng', 'tinyjpg', 'squoosh'], parts: [images, compress] },
  { purpose: '转换图片格式', aliases: ['图片格式转换', '图片转换', 'image converter', 'convert image', 'heic to jpg', 'webp to png'] },
  { purpose: '放大修复图片', aliases: ['图片放大', '无损放大', '照片修复', 'image upscaler', 'upscale image', 'upscayl'] },
  { purpose: '识别图片文字', context: ['图片', '照片', '图中', '图上', '上', '文字', '字', '提取', '取出'], aliases: ['文字识别', '图片转文字', '提取文字', '提取图片文字', '识图取字', '识别文字', '图片转文本', 'ocr', 'optical character recognition', 'image to text', 'tesseract'], parts: [images, ['提取字', '取字', '识别', '字提出来', '字复制出来', '字取出来', '字抠出来', '文字提取', '提取', '转文字', '转成文字', '转成文本', '字转出来', 'extract text']] },
  { purpose: '截取屏幕', context: ['电脑', '屏幕', '键盘', '截取'], aliases: ['截图', '截屏', '屏幕截图', 'screenshot', 'screen capture', 'sharex'] },
  { purpose: '录制屏幕', aliases: ['录屏', '屏幕录制', 'screen recorder', 'screen recording'] },
  { purpose: '合并 PDF', aliases: ['合并pdf', 'pdf合并', '合并 pdf', 'pdf 合并', 'merge pdf', 'pdf merger'], parts: [['pdf'], merge] },
  { purpose: '拆分 PDF', aliases: ['拆分pdf', 'pdf拆分', '拆分 pdf', 'pdf 拆分', 'split pdf', 'pdf splitter'], parts: [['pdf'], ['拆分', '分开', '分割', '拆开', 'split', 'splitter']] },
  { directional: true, purpose: 'PDF 转 Word', context: ['convert', '转换', '文件'], aliases: ['pdf to word', 'pdf to docx', 'pdf转word', 'pdf转成word', 'pdf 转 word', 'pdf-to-word', 'pdf-to-docx', 'pdf转docx', 'pdf 转 docx'] },
  { directional: true, purpose: 'Word 转 PDF', context: ['convert', '转换', '文件'], aliases: ['word to pdf', 'docx to pdf', 'word转pdf', 'word转成pdf', 'word 转 pdf', 'word-to-pdf', 'docx-to-pdf', 'docx转pdf', 'docx 转 pdf'] },
  { purpose: '转换 PDF', aliases: ['pdf转换', 'pdf 转换', 'pdf converter', 'convert pdf'] },
  { purpose: '转换文件格式', aliases: ['格式转换', '文件转换', 'file converter', 'convert files', 'cloudconvert'] },
  { purpose: '剪辑视频', aliases: ['视频剪辑', '剪辑视频', '视频裁剪', 'video editor', 'video editing', 'trim video', 'capcut', '剪映'], parts: [['视频', '影片', 'video', 'videos'], [...edit, '剪辑', '剪切', '剪短', '裁剪', 'trim']] },
  { purpose: '压缩视频', context: sizeContext, aliases: ['视频压缩', '压缩视频', 'video compressor', 'compress video', 'handbrake'], parts: [['视频', '影片', '录像', 'video', 'videos'], compress] },
  { directional: true, purpose: '语音转文字', aliases: ['语音转文字', '语音转成文字', '音频转文字', '音频转成文字', '录音转文字', '录音转成文字', '音频转文本', '语音识别', 'speech to text', 'audio transcription', 'transcribe audio'] },
  { directional: true, purpose: '文字转语音', context: ['让', '电脑', '手机', '听听', '听', '给我', '来'], aliases: ['文字转语音', '文本转语音', '文字朗读', '语音合成', 'text to speech', 'text-to-speech', 'tts'], parts: [writing, readAloud] },
  { purpose: '转录视频', aliases: ['视频转文字', '视频转录', 'video transcription', 'video to text', 'transcribe video', 'video transcript'] },
  { purpose: '翻译文字', context: ['文本', '文字', '网页', '句子', '段落', '成', '为', '到', '单词', '临时', '短句', '话', '句', '原文', 'sentence', 'sentences', 'text'], aliases: ['翻译', 'translation', 'translator', 'translate', 'deepl'] },
  { purpose: '挑选配色', aliases: ['配色', '调色板', 'color palette', 'colour palette', 'coolors', 'colorhunt'] },
  { purpose: '查找字体', aliases: ['字体', 'font', 'fonts', 'google fonts'] },
  { purpose: '查找图标', aliases: ['图标', 'icon', 'icons', 'lucide', 'iconify'] },
  { purpose: '绘制流程图', context: ['流程', '做个'], aliases: ['流程图', 'flowchart', 'flow chart', 'draw.io', 'diagrams.net'] },
  { purpose: '绘制思维导图', aliases: ['思维导图', 'mind map', 'mindmap', 'xmind'] },
  { purpose: '测试正则表达式', context: ['表达式', '测试', '匹配', '试', '试试'], aliases: ['正则', '正则表达式', 'regex', 'regular expression', 'regex101', 'regexr'] },
  { purpose: '格式化 JSON', aliases: ['json格式化', 'json 格式化', 'json formatter', 'format json', 'jsonlint'], parts: [['json'], ['格式化', '美化', '排版', '整理', '排一下版', 'format', 'formatter', 'beautify', 'prettify', 'beautifier']] },
  { purpose: '编辑 Markdown', context: ['写', '撰写', '编辑器'], aliases: ['markdown编辑器', 'markdown 编辑器', 'markdown editor', 'stackedit', 'dillinger'], parts: [['markdown', 'md'], ['写', '编辑', '编辑器', 'write', 'editor']] },
  { directional: true, purpose: 'Markdown 转 HTML', context: ['convert', '格式', '文件'], aliases: ['markdown to html', 'markdown-to-html', 'markdown转html', 'md to html'] },
  { directional: true, purpose: 'HTML 转 Markdown', context: ['convert', '格式', '文件'], aliases: ['html to markdown', 'html-to-markdown', 'html转markdown', 'html to md'] },
  { purpose: '管理待办事项', aliases: ['待办', '待办清单', '任务清单', 'todo list', 'to-do list', 'task manager', 'todoist'] },
  { purpose: '番茄钟计时', context: ['专注', '计时', '学习', '工作'], aliases: ['番茄钟', '番茄工作法', '专注计时', '专注钟', 'pomodoro', 'pomofocus', 'focus timer'] },
  { purpose: '测试网络速度', context: ['看看', '我家', '家里', '在家', '家用', '有', '多快'], aliases: ['网速测试', '测试网速', '测网速', '测速', 'speed test', 'speedtest'], parts: [['网络', '宽带', '网速', '带宽', '网', 'internet', 'network', 'bandwidth'], ['测速', '多快', '测一下', '测测', '测', '速度', 'speed']] },
  { purpose: '传输文件', context: ['手机', '电脑', '之间', '和', '从', '到', '互相', '文件', '给', '朋友'], aliases: ['文件传输', '传文件', '发送文件', 'file transfer', 'send files', 'snapdrop', 'pairdrop'], parts: [['文件', '资料', 'files', 'file'], ['发给', '互传', '传送', '传输', '传给', '分享', '传到', '发送', 'transfer', 'send', 'share']] },
  { purpose: '编辑图片', aliases: ['修图', '修照片', '修相片', 'p图', '修饰照片', '图片编辑', '照片编辑', '图像编辑', 'photo editor', 'image editor', 'photo editing', 'photopea', 'pixlr'], parts: [images, edit] },
  { purpose: '调整图片尺寸', aliases: ['改尺寸', '调整图片大小', '调整尺寸', '图片缩放', 'image resizer', 'resize image'], parts: [images, ['尺寸', '改大小', '调大小', '改分辨率', 'resize', 'resizer', 'resizing']] },
  { purpose: '裁剪图片', aliases: ['裁图', '裁剪图片', '图片裁剪', 'crop image'], parts: [images, ['裁剪', '剪裁', '裁切', 'crop', 'cropper']] },
  { purpose: '拼接图片', aliases: ['拼图工具', '拼长图', '照片拼贴', 'photo collage', 'collage maker'], parts: [images, merge] },
  { purpose: '绘制白板', context: ['手绘', '一起', '协作', '草图', '写写画画'], aliases: ['白板', '协作画板', '手绘画板', 'whiteboard', 'whiteboarding', 'white board', 'excalidraw', 'tldraw'] },
  { purpose: '查询浏览器兼容性', details: [['css', 'css3'], ['html', 'html5']], context: ['各个', '各种', '哪些', '属性', '特性'], aliases: ['浏览器兼容性', '浏览器支持', '浏览器兼容', '兼容性表', 'browser support', 'browser compatibility', 'can i use', 'caniuse'], parts: [['浏览器', 'browser', 'browsers'], ['支不支持', '是否支持', '能不能用', '兼不兼容', '兼容性', '支持', '兼容', 'support', 'compatibility']] },
  { purpose: '压缩 PDF', context: sizeContext, aliases: ['pdf压缩', '压缩pdf', 'compress pdf'], parts: [['pdf'], compress] },
  { purpose: '编辑 PDF', aliases: ['pdf编辑', '编辑pdf', 'pdf editor'], parts: [['pdf'], edit] },
  { purpose: '转换动图', context: [...conversion, '变成', '做成', '视频', 'gif', '表情', '发', '到', '群', '聊天', '微信'], aliases: ['动图', '做gif', 'gif制作', 'animated gif', 'gif maker', 'gif converter', 'ezgif'], parts: [['gif'], ['制作', '生成', '转换', '视频', '转成', 'video', 'maker', 'converter']] },
  { purpose: '生成二维码', context: [...conversion, '网址', '链接', '变成', '做成', '手机', '让', '别人', '扫', '扫码'], aliases: ['二维码', '二维码生成器', 'qr code', 'qrcode', 'qr-code', 'qr generator', 'qr codes'] },
  { purpose: '生成条形码', aliases: ['条码', '条形码', 'barcode', 'bar code'] },
  { purpose: '换算汇率', context: [...currencies, ...conversion, '今天', '实时', '计算', '外币', '货币'], aliases: ['汇率', '换汇', '外汇换算', '货币转换', '货币换算', 'exchange rates', 'exchange rate', 'currency converter', 'currency conversion', '汇价'], parts: [currencies, conversion] },
  { purpose: '换算食材重量', aliases: ['食材重量', '烘焙换算', 'ingredient weight', 'ingredient weights', 'baking conversions'], parts: [['面粉', '糖', '盐', '牛奶', '奶油', '黄油', '食材', '烘焙材料', '烘焙用料', '烘焙', 'flour', 'sugar', 'butter'], ['杯', '勺', '克', '盎司', 'cup', 'cups', 'grams', 'ounces']], context: [...conversion, '半', '一', '两', '成', '从', '数', '白', '砂', '小', '大'] },
  { purpose: '换算单位', context: [...measures, ...conversion, '计量', '一'], aliases: ['单位转换', '单位换算', '换算单位', 'unit conversion', 'unit converter', 'convert units'], parts: [[...measures, '计量单位'], conversion] },
  { purpose: '查询时差', context: ['各地', '几点', '时间', '差多少', '小时'], aliases: ['时差', '时区', '世界时间', '世界时钟', 'time zone', 'timezone', 'world clock', 'time difference'], parts: [['世界', '全球', '各国'], ['几点', '时间', '时钟']] },
  { purpose: '统计字数', context: [...writing, '这段', '这篇', '有', '统计', '数数', '数一数', 'paragraph', 'paragraphs', 'long', 'short', 'essay'], aliases: ['字数', '字符数', '单词数', '词数', '数一数字', '多少字', '几个字', 'word count', 'wordcounter', 'word counter', 'character counter', 'character count'], parts: [writing, ['计数', '统计', '计字', '个字', 'count', 'counter']] },
  { purpose: '比较文本差异', context: ['两段', '两份', '哪里', '有什么', '有什么区别', '哪些', '有', '不同', '差异', '两篇', '都', '改动', '改', '修改'], aliases: ['文本对比', '文本比较', '文本比对', '文字对比', '对比文本', '对比差异', 'text diff', 'diffchecker', 'diff checker', 'compare text'], parts: [[...writing, '文档', '版本', '代码', '文件', 'versions'], compare] },
  { purpose: '练习打字', context: ['练习', '练', '速度', '多快', '有', '测试', '每分钟', '每秒', '速度测试'], aliases: ['打字', '打字速度', '打字测速', '打字 测速', 'typing speed test', '打多少字', '打几个字', '盲打', 'typing', 'monkeytype', 'type test', 'wpm'] },
  { purpose: '查询数据泄露', context: ['自己', '被', '过', '是否', '有', '没', '我', 'check', 'if', 'was', 'has', 'been'], aliases: ['数据泄露', '泄露查询', '泄密查询', 'have i been pwned', 'haveibeenpwned', 'data breaches', 'data breach'], parts: [['邮箱', '邮件', '账户', '账号', '密码', 'email', 'password', 'account'], ['泄露', '泄漏', '暴露', '被盗', '泄密', 'breach', 'leaked', 'compromised', 'pwned']] },
  { purpose: '绘制函数图像', context: ['成', '出', '输入', '交点', '坐标', '零点', '求', '计算'], aliases: ['函数图像', '函数图象', '函数图', '函数曲线', '图形计算器', 'graphing calculator', 'graphing tool', 'function plotter', 'desmos', 'geogebra'], parts: [['函数', '数学', '方程', 'function', 'functions'], ['画', '图像', '曲线', '绘制', '绘图', 'plot', 'plotter', 'graph']] },
  { purpose: '查询化学元素', context: ['元素', '化学', '周期表', '数据', '是多少', '氢', '碳', '氧', '铁', '铜', '金', '银', '铝', '锌', '钠', '氯'], aliases: ['元素周期表', '化学元素', '元素表', '原子量', '元素周期', '原子序数', 'periodic table', 'chemical elements', 'ptable'] },
  { purpose: '随机抽取', details: [['姓名', '名字', '人名', '抽人', '点名', 'name', 'names']], context: ['输入', '输', '抽取', '转盘', '随机', '抽一个', 'list', 'pick', 'choose', 'select', 'from', 'winner', 'name', 'names'], aliases: ['抽签', '抽奖', '随机选', '随机抽', '随机抽取', '随机点名', '随机数', '转盘', 'random picker', 'random number', 'random name', 'wheel of names', 'random.org'], parts: [['randomly', 'random'], ['picker', 'winner', 'name', 'number', 'names']] },
  { purpose: '查看天气', details: cities, context: forecastContext, aliases: ['天气', '天气预报', '气温', 'weather', 'forecast', '降雨', '下雨'] },
  { purpose: '查询空气质量', details: cities, context: forecastContext, aliases: ['空气质量', '空气污染', '空气指数', '雾霾', 'air quality', 'air pollution', 'aqi', 'pm2.5'] },
  { purpose: '清洁家电', details: appliances, context: ['水垢', '去掉', '清除', '去除', '里面', '上面'], aliases: ['家电清洁', '清洗家电'], parts: [appliances.flat(), ['清理', '清洗', '清洁', '除垢', '水垢', '去除水垢', 'clean', 'cleaning', 'descale', 'descaling']] },
  { purpose: '计算日期间隔', context: ['一', '两', '之间', '几', '还', '有', '天数'], aliases: ['日期间隔', '日期差', 'date duration', 'date difference'], parts: [['天', '日期', 'dates'], ['之间隔', '间隔', '隔了', '相隔', '相差', '相距', 'between']] },
  { purpose: '恢复关闭的标签页', context: ['刚', '刚刚', '刚才', '关闭', '关掉', '关了', '误关', '浏览器', '上次', '不小心'], aliases: ['恢复会话', 'reopen closed tab', 'restore tabs'], parts: [['标签页', '标签', '窗口', '网页', '页面', 'tab', 'tabs', 'window', 'session'], ['找回来', '找回', '恢复', '还原', '重新打开', '重开', 'restore', 'reopen']] },
  { purpose: '查菜谱', context: ['家常', '大全', '做法', '做菜', '美食'], aliases: ['菜谱', '食谱', '家常菜', 'recipe', 'recipes'] },
  { purpose: '培养面包酵种', context: ['面包', '养', '喂养', '喂', '养护', '续种', '培养', '制作', '做法', '维护', '保存'], aliases: ['天然酵种', '面包酵种', '天然酵母种', '酸种', '鲁邦种', '酵种', '酵头', 'sourdough starter', 'sourdough culture', 'levain'] },
  { purpose: '烧烫伤资料', context: ['被', '开水', '热水', '后', '以后', '处理', '方法', '办', '急救', '护理'], aliases: ['烧烫伤', '烫伤', '烧伤', 'burns and scalds', 'scalds', 'burn injuries', 'burn injury', 'burn care', 'burn treatment', 'first aid for burns'] },
  { purpose: '查询地图', details: cities, aliases: ['地图', '行车路线', '导航路线', 'maps', 'openstreetmap', 'map directions'] },
  { purpose: '查询词义', context: ['意思', '含义', '释义', '怎么读', '什么意思'], aliases: ['词典', '字典', '查单词', '查词', 'dictionary', 'thesaurus'], parts: [['单词', '词语', 'word'], ['意思', '含义', '释义', 'meaning', 'definition']] },
  { purpose: '计时', aliases: ['倒计时', '计时器', '秒表', 'stopwatch', 'timer', 'countdown'] },
  { purpose: '查询域名归属', aliases: ['域名查询', '查域名', '域名信息', 'whois'] },
  { purpose: '查询 IP 地址', context: ['我的', '本机', '地址', '公网', '外网', '当前'], aliases: ['查ip', 'ip查询', 'ip地址', 'ip 地址', '公网ip', '外网ip', 'ip address', 'what is my ip', 'ip lookup'], parts: [['ip'], ['公网', '外网', '本机', '地址', '查询', 'address', 'lookup']] },
  { purpose: '缩短链接', context: ['长', '网址', '链接', '短', '变成', '生成'], aliases: ['短网址', '短链接', '短链', '网址缩短', '缩短链接', 'url shortener', 'short links', 'shorten url', 'tinyurl'], parts: [['网址', '链接', 'url', 'link'], ['缩短', '变短', '转短', 'shorten', 'shortener']] },
  { purpose: '临时邮箱', context: ['收邮件', '接收邮件', '收信', 'receive', 'email'], aliases: ['临时邮箱', '临时邮件', '一次性邮箱', 'temporary email', 'temp mail', 'temporary mail', 'disposable email', 'disposable mail', 'temporary inbox'] },
  { purpose: '转换时间戳', context: [...conversion, 'unix', 'epoch', '日期', '北京时间', '时间', 'date', 'datetime'], aliases: ['时间戳', 'unix时间', 'timestamp converter', 'epoch converter', 'unix time', 'unix timestamp'] },
  { purpose: '生成密码', context: ['安全', '随机', '复杂', '强', '高强度', 'strong', 'secure', 'random'], aliases: ['密码生成器', '随机密码', 'password generator', 'passphrase generator'], parts: [['密码', '口令', 'password', 'passwords'], ['生成', '创建', 'generate', 'generator', 'create']] },
  { purpose: '计算房贷', context: ['还', '还款', '每月', '月供', '利息', '计算', '计算器', '多少钱', '多少', 'monthly', 'payment', 'calculate'], aliases: ['房贷', '住房贷款', '按揭贷款', 'mortgage calculator', 'mortgage payment'] },
  { purpose: '编辑代码', aliases: ['代码编辑器', '运行代码', '在线编程', 'code editor', 'code playground', 'codepen', 'jsfiddle'] },
  { purpose: '测试接口', aliases: ['接口测试', '调接口', '调试接口', 'api测试', 'api tester', 'api platform', 'http client', 'postman', 'hoppscotch'] },
  { purpose: '查找免费图片', aliases: ['图片素材', '免费图库', '无版权图片', '免费图片', '免版权图片', 'stock photos', 'free images', 'unsplash', 'pexels', 'pixabay'] },
  { purpose: '查找论文', aliases: ['学术搜索', '搜论文', '查论文', '学术论文', 'scholar', 'arxiv', 'research papers'] },
  { purpose: '查找表情', aliases: ['表情符号', '表情包', 'emoji', 'emojis', 'emojipedia'] },
  { purpose: '制作演示文稿', aliases: ['做ppt', '演示文稿', '幻灯片', 'presentation maker', 'slides', 'presentations'] },
  { purpose: '记录笔记', aliases: ['记笔记', '笔记本', '笔记软件', '便签', 'note taking', 'note-taking', 'notepad'] }
];
