export interface Topic {
  purpose: string;
  aliases: string[];
  parts?: [string[], string[]];
  context?: string[];
  alternatives?: string[];
}

const images = ['图片', '照片', '相片', '图像', '图档', 'image', 'images', 'photo', 'photos', 'picture', 'pictures', 'png', 'jpg', 'jpeg', 'webp'];
const compress = ['压缩', '压小', '变小', '减小', '缩小', '瘦身', 'compress', 'compression', 'compressor', 'reduce size', 'reduce the size'];
const edit = ['编辑', '修改', '美化', 'edit', 'editing', 'editor'];
const merge = ['合并', '合成', '拼成', '拼接', '合到', '合在', '并成', '合为', 'merge', 'merger', 'combine', 'join'];
const compare = ['对比', '比较', '比对', '差异', '区别', '不同', '不一样', 'diff', 'difference', 'compare', 'comparison'];
const writing = ['文本', '文章', '文字', '两段话', '两段字', 'text', 'texts', 'word', 'words', 'document', 'documents'];

// aliases 是明确叫法，parts 允许对象和操作分开出现。一个宽泛词不能单独证明网页用途。
export const topics: Topic[] = [
  { purpose: '移除图片背景', context: ['照片', '图片', '图像', '图', '照片上', '图片上'], aliases: ['抠图', '去背景', '移除背景', '去掉背景', '去除背景', '背景移除', '背景去除', 'remove background', 'background removal', 'background remover', 'rembg', 'remove.bg'], parts: [['背景', 'background'], ['去掉', '去除', '移除', '删掉', '删除', 'remove', 'remover', 'removal']], alternatives: ['image cutout', 'transparent background'] },
  { purpose: '压缩图片', aliases: ['图片压缩', '压缩图片', '照片压缩', 'image compression', 'compress image', 'image compressor', 'tinypng', 'tinyjpg', 'squoosh'], parts: [images, compress] },
  { purpose: '转换图片格式', aliases: ['图片格式转换', '图片转换', 'image converter', 'convert image', 'heic to jpg', 'webp to png'] },
  { purpose: '放大修复图片', aliases: ['图片放大', '无损放大', '照片修复', 'image upscaler', 'upscale image', 'upscayl'] },
  { purpose: '识别图片文字', context: ['图片', '照片', '图中', '图上', '文字', '字'], aliases: ['文字识别', '图片转文字', '提取文字', '提取图片文字', '识图取字', '识别文字', '图片转文本', 'ocr', 'optical character recognition', 'image to text', 'tesseract'], parts: [images, ['提取字', '取字', '识别', '文字提取', '提取', '转文字', '转成文字', '转成文本', '字转出来', 'extract text']] },
  { purpose: '截取屏幕', aliases: ['截图', '屏幕截图', 'screenshot', 'screen capture', 'sharex'] },
  { purpose: '录制屏幕', aliases: ['录屏', '屏幕录制', 'screen recorder', 'screen recording'] },
  { purpose: '合并 PDF', aliases: ['合并pdf', 'pdf合并', '合并 pdf', 'pdf 合并', 'merge pdf', 'pdf merger'], parts: [['pdf'], merge] },
  { purpose: '拆分 PDF', aliases: ['拆分pdf', 'pdf拆分', '拆分 pdf', 'pdf 拆分', 'split pdf', 'pdf splitter'], parts: [['pdf'], ['拆分', '分开', '分割', '拆开', 'split', 'splitter']] },
  { purpose: '转换 PDF', aliases: ['pdf转换', 'pdf 转换', 'pdf converter', 'convert pdf', 'pdf to word', 'word to pdf'] },
  { purpose: '转换文件格式', aliases: ['格式转换', '文件转换', 'file converter', 'convert files', 'cloudconvert'] },
  { purpose: '剪辑视频', aliases: ['视频剪辑', '剪辑视频', '视频裁剪', 'video editor', 'video editing', 'trim video', 'capcut', '剪映'], parts: [['视频', '影片', 'video', 'videos'], [...edit, '剪辑', '剪切', '剪短', '裁剪', 'trim']] },
  { purpose: '压缩视频', aliases: ['视频压缩', '压缩视频', 'video compressor', 'compress video', 'handbrake'], parts: [['视频', '影片', '录像', 'video', 'videos'], compress] },
  { purpose: '语音转文字', aliases: ['语音转文字', '音频转文字', '录音转文字', '语音识别', 'speech to text', 'audio transcription', 'transcribe audio'] },
  { purpose: '转录视频', aliases: ['视频转文字', '视频转录', 'video transcription', 'video to text', 'transcribe video', 'video transcript'] },
  { purpose: '翻译文字', context: ['文本', '文字', '网页', '句子', '单词'], aliases: ['翻译', 'translation', 'translator', 'translate', 'deepl'] },
  { purpose: '挑选配色', aliases: ['配色', '调色板', 'color palette', 'colour palette', 'coolors', 'colorhunt'] },
  { purpose: '查找字体', aliases: ['字体', 'font', 'fonts', 'google fonts'] },
  { purpose: '查找图标', aliases: ['图标', 'icon', 'icons', 'lucide', 'iconify'] },
  { purpose: '绘制流程图', context: ['流程', '做个'], aliases: ['流程图', 'flowchart', 'flow chart', 'draw.io', 'diagrams.net'] },
  { purpose: '绘制思维导图', aliases: ['思维导图', 'mind map', 'mindmap', 'xmind'] },
  { purpose: '测试正则表达式', context: ['表达式', '测试', '匹配'], aliases: ['正则', '正则表达式', 'regex', 'regular expression', 'regex101', 'regexr'] },
  { purpose: '格式化 JSON', aliases: ['json格式化', 'json 格式化', 'json formatter', 'format json', 'jsonlint'], parts: [['json'], ['格式化', '美化', '排版', '整理', '排一下版', 'format', 'formatter', 'beautify', 'prettify', 'beautifier']] },
  { purpose: '编辑 Markdown', aliases: ['markdown编辑器', 'markdown 编辑器', 'markdown editor', 'stackedit', 'dillinger'] },
  { purpose: '管理待办事项', aliases: ['待办', '待办清单', '任务清单', 'todo list', 'to-do list', 'task manager', 'todoist'] },
  { purpose: '番茄钟计时', aliases: ['番茄钟', '番茄工作法', 'pomodoro', 'pomofocus'] },
  { purpose: '测试网络速度', context: ['看看', '有', '多快'], aliases: ['网速测试', '测网速', '测速', 'speed test', 'speedtest'], parts: [['网络', '宽带', '网速', '带宽', '网', 'internet', 'network', 'bandwidth'], ['测速', '多快', '测一下', '测测', '测', '速度', 'speed']] },
  { purpose: '传输文件', aliases: ['文件传输', '传文件', '发送文件', 'file transfer', 'send files', 'snapdrop', 'pairdrop'], parts: [['文件', '资料', 'files', 'file'], ['发给', '互传', '传送', '传输', '传给', '分享', '传到', '发送', 'transfer', 'send', 'share']] },
  { purpose: '编辑图片', aliases: ['修图', '修照片', '修相片', 'p图', '修饰照片', '图片编辑', '照片编辑', '图像编辑', 'photo editor', 'image editor', 'photo editing', 'photopea', 'pixlr'], parts: [images, edit] },
  { purpose: '调整图片尺寸', aliases: ['改尺寸', '调整图片大小', '调整尺寸', '图片缩放', 'image resizer', 'resize image'], parts: [images, ['尺寸', '改大小', '调大小', '改分辨率', 'resize', 'resizer', 'resizing']] },
  { purpose: '裁剪图片', aliases: ['裁图', '裁剪图片', '图片裁剪', 'crop image'], parts: [images, ['裁剪', '剪裁', '裁切', 'crop', 'cropper']] },
  { purpose: '拼接图片', aliases: ['拼图工具', '拼长图', '照片拼贴', 'photo collage', 'collage maker'], parts: [images, merge] },
  { purpose: '绘制白板', context: ['手绘', '一起', '协作', '草图', '写写画画'], aliases: ['白板', '协作画板', '手绘画板', 'whiteboard', 'whiteboarding', 'white board', 'excalidraw', 'tldraw'] },
  { purpose: '查询浏览器兼容性', context: ['各个', '各种'], aliases: ['浏览器兼容性', '浏览器支持', '浏览器兼容', '兼容性表', 'browser support', 'browser compatibility', 'can i use', 'caniuse'], parts: [['浏览器', 'browser', 'browsers'], ['支不支持', '是否支持', '能不能用', '兼不兼容', '兼容性', '支持', '兼容', 'support', 'compatibility']] },
  { purpose: '压缩 PDF', aliases: ['pdf压缩', '压缩pdf', 'compress pdf'], parts: [['pdf'], compress] },
  { purpose: '编辑 PDF', aliases: ['pdf编辑', '编辑pdf', 'pdf editor'], parts: [['pdf'], edit] },
  { purpose: '转换动图', context: ['转成', '转换成', '变成', '转', '视频', 'gif'], aliases: ['动图', '做gif', 'gif制作', 'animated gif', 'gif maker', 'gif converter', 'ezgif'], parts: [['gif'], ['制作', '生成', '转换', '视频', '转成', 'video', 'maker', 'converter']] },
  { purpose: '生成二维码', context: ['网址', '链接', '转成', '变成', '转换成'], aliases: ['二维码', '二维码生成器', 'qr code', 'qrcode', 'qr-code', 'qr generator', 'qr codes'] },
  { purpose: '生成条形码', aliases: ['条码', '条形码', 'barcode', 'bar code'] },
  { purpose: '换算汇率', context: ['今天', '实时', '换算', '计算'], aliases: ['汇率', '换汇', '外汇换算', '货币转换', '货币换算', 'exchange rates', 'exchange rate', 'currency converter', 'currency conversion', '汇价'] },
  { purpose: '换算单位', aliases: ['单位转换', '单位换算', '换算单位', 'unit conversion', 'unit converter', 'convert units'] },
  { purpose: '查询时差', aliases: ['时差', '时区', '世界时间', '世界时钟', 'time zone', 'timezone', 'world clock'] },
  { purpose: '统计字数', context: ['文字', '文章', '这段', '这篇', '有', '统计', '数数', '数一数'], aliases: ['字数', '字符数', '数一数字', '多少字', '几个字', 'word count', 'wordcounter', 'word counter', 'character counter', 'character count'], parts: [writing, ['计数', '统计', '计字', '个字', 'count', 'counter']] },
  { purpose: '比较文本差异', context: ['两段', '两份', '哪里', '有什么', '有什么区别', '哪些', '有', '不同', '差异', '两篇'], aliases: ['文本对比', '文本比较', '文本比对', '文字对比', '对比文本', '对比差异', 'text diff', 'diffchecker', 'diff checker', 'compare text'], parts: [writing, compare] },
  { purpose: '练习打字', context: ['练习', '练', '速度', '多快', '有', '测试'], aliases: ['打字', '打字速度', '盲打', 'typing', 'monkeytype', 'type test', 'wpm'] },
  { purpose: '查询数据泄露', context: ['自己', '被', '过', '是否', '有', '没', '我'], aliases: ['数据泄露', '泄露查询', '泄密查询', 'have i been pwned', 'haveibeenpwned', 'data breaches', 'data breach'], parts: [['邮箱', '邮件', '账户', '账号', '密码', 'email', 'password', 'account'], ['泄露', '泄漏', '暴露', '被盗', '泄密', 'breach', 'leaked', 'compromised', 'pwned']] },
  { purpose: '绘制函数图像', aliases: ['函数图像', '函数图象', '函数图', '函数曲线', '图形计算器', 'graphing calculator', 'graphing tool', 'function plotter', 'desmos', 'geogebra'], parts: [['函数', '数学', '方程', 'function', 'functions'], ['画', '图像', '曲线', '绘制', '绘图', 'plot', 'plotter', 'graph']] },
  { purpose: '查询化学元素', context: ['元素', '化学', '周期表', '数据'], aliases: ['元素周期表', '化学元素', '元素表', '原子量', '元素周期', '原子序数', 'periodic table', 'chemical elements', 'ptable'] },
  { purpose: '随机抽取', context: ['转盘', '随机', '一个', '小', '大', '抽一个'], aliases: ['抽签', '抽奖', '随机选', '随机抽', '随机点名', '随机数', '转盘', 'random picker', 'random number', 'random name', 'wheel of names', 'random.org'] },
  { purpose: '查看天气', aliases: ['天气', '天气预报', '气温', 'weather', 'forecast', '降雨', '下雨'] },
  { purpose: '查询地图', aliases: ['地图', '行车路线', '导航路线', 'maps', 'openstreetmap', 'map directions'] },
  { purpose: '查询词义', aliases: ['词典', '字典', '查单词', '查词', 'dictionary', 'thesaurus'] },
  { purpose: '计时', aliases: ['倒计时', '计时器', '秒表', 'stopwatch', 'timer', 'countdown'] },
  { purpose: '查询域名归属', aliases: ['域名查询', '查域名', '域名信息', 'whois'] },
  { purpose: '查询 IP 地址', aliases: ['查ip', 'ip查询', 'ip地址', 'ip 地址', 'ip address', 'what is my ip', 'ip lookup'] },
  { purpose: '转换时间戳', aliases: ['时间戳', 'unix时间', 'timestamp converter', 'epoch converter', 'unix time'] },
  { purpose: '编辑代码', aliases: ['代码编辑器', '运行代码', '在线编程', 'code editor', 'code playground', 'codepen', 'jsfiddle'] },
  { purpose: '测试接口', aliases: ['接口测试', '调接口', '调试接口', 'api测试', 'api tester', 'api platform', 'http client', 'postman', 'hoppscotch'] },
  { purpose: '查找免费图片', aliases: ['图片素材', '免费图库', '无版权图片', '免费图片', '免版权图片', 'stock photos', 'free images', 'unsplash', 'pexels', 'pixabay'] },
  { purpose: '查找论文', aliases: ['学术搜索', '搜论文', '查论文', '学术论文', 'scholar', 'arxiv', 'research papers'] },
  { purpose: '查找表情', aliases: ['表情符号', '表情包', 'emoji', 'emojis', 'emojipedia'] },
  { purpose: '制作演示文稿', aliases: ['做ppt', '演示文稿', '幻灯片', 'presentation maker', 'slides', 'presentations'] },
  { purpose: '记录笔记', aliases: ['记笔记', '笔记本', '笔记软件', '便签', 'note taking', 'note-taking', 'notepad'] }
];
