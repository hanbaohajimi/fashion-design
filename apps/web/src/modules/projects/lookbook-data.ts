export interface LookPiece {
  name: string;
  english: string;
  detail: string;
  x: number;
  y: number;
}

function piece(name: string, english: string, detail: string, x: number, y: number): LookPiece {
  return { name, english, detail, x, y };
}

export const looks = [
  { name: "Somewhere Else", foot: .0501, pieces: [
    piece("罗纹背心", "Ribbed Tank Top", "白色罗纹在敞开的门襟之间形成一块干净的留白。", 52, 44),
    piece("蓝白条纹衬衫", "Striped Open Shirt", "细条纹沿前身垂落，翻领和卷起的袖口改变了条纹的方向。", 80, 40),
    piece("编织腰带", "Braided Belt", "棕色编织纹理落在腰间，分开浅色牛仔与白色内搭。", 44, 57),
  ] },
  { name: "Dial-Up", foot: .0501, pieces: [
    piece("灯芯绒夹克", "Corduroy Trucker", "沙棕色灯芯绒、翻领和贴袋给上身留出清楚的轮廓。", 76, 45),
    piece("打褶短裤", "Pleated Shorts", "橄榄绿短裤的前褶给裤腿留出松量。", 54, 68),
    piece("麂皮便鞋", "Suede Moccasin", "柔软的棕色鞋面呼应夹克，白袜留出一段明亮间隔。", 45, 87),
  ] },
  { name: "Long Walks", foot: .0656, pieces: [
    piece("抓绒上衣", "Polar Fleece Zip", "淡紫色抓绒与半开拉链带来轻松的上身轮廓。", 66, 47),
    piece("尼龙短裤", "Nylon Hike Shorts", "黑色尼龙与柔软抓绒形成材质对照。", 51, 64),
    piece("网面运动鞋", "Mesh Trainers", "浅灰网面和厚鞋底接住上身的体积。", 48, 87),
  ] },
  { name: "Low Battery", foot: .0582, pieces: [
    piece("黄色冲锋衣", "Yellow Anorak Shell", "亮黄外层让轮廓在人群中一眼可辨。", 76, 47),
    piece("抓绒运动裤", "Fleece Joggers", "深灰裤身在脚踝处收拢。", 43, 70),
    piece("厚底凉鞋", "Chunky Sandals", "宽鞋带与厚底延续运动装的分量。", 46, 88),
  ] },
  { name: "No Reply", foot: .065, pieces: [
    piece("藏蓝高领针织衫", "Navy Rollneck Knit", "贴颈的针织领口收住肩颈线条。", 72, 41),
    piece("羊毛长裤", "Wool Trousers", "宽松的灰色裤腿自然垂落。", 51, 68),
    piece("玛丽珍鞋", "Leather Mary Janes", "黑色横带与圆鞋头为裤脚收尾。", 45, 89),
  ] },
  { name: "Analog", foot: .047, pieces: [
    piece("灯芯绒西装", "Corduroy Blazer", "棕色绒面和翻驳领勾出外套结构。", 75, 45),
    piece("黑色窄腿牛仔裤", "Black Slim Jeans", "深色窄裤线与宽松外套拉开比例。", 51, 70),
    piece("沙漠短靴", "Desert Boots", "沙色短靴呼应上身的暖色调。", 46, 88),
  ] },
  { name: "Rewind", foot: .0377, pieces: [
    piece("水洗黑连帽衫", "Faded Black Hoodie", "褪色黑和宽松的帽身保留日常穿着感。", 69, 43),
    piece("工装长裤", "Carpenter Trousers", "浅色工装裤把重心从肩部向下拉开。", 51, 72),
    piece("复古球场鞋", "Retro Court Sneaker", "平底运动鞋接住宽松的裤脚。", 56, 92),
  ] },
  { name: "Out Of Office", foot: .0891, pieces: [
    piece("亚麻开领衬衫", "Linen Camp Shirt", "柔和的绿与敞开的小翻领让上身显得轻盈。", 65, 47),
    piece("百慕大短裤", "Pleated Bermuda", "浅色短裤在膝上留出利落的长度。", 43, 68),
    piece("皮革拖鞋", "Leather Slides", "简洁鞋面延续轻便的穿着比例。", 60, 86),
  ] },
  { name: "Paper Maps", foot: .0588, pieces: [
    piece("橄榄球衫", "Rugby Top", "红蓝宽横条突出肩部，白色翻领提亮脸部。", 66, 41),
    piece("锥形卡其裤", "Tapered Khakis", "浅卡其色裤管向鞋面逐渐收窄。", 51, 72),
    piece("麂皮低帮鞋", "Suede Low-Tops", "低帮鞋口使卷起的裤脚保持轻快。", 48, 88),
  ] },
] as const;

export const lookNumber = (index: number) => String(index + 1).padStart(2, "0");
export const lookImage = (index: number, small = false) =>
  `/lookbook/look-${lookNumber(index)}${small ? "-sm" : ""}.webp`;
export const wrapLook = (index: number) => ((index % looks.length) + looks.length) % looks.length;

export function packshot(index: number, item: number, detail = false) {
  const sheet = Math.floor(index / 3) + 1;
  return {
    backgroundImage: `url("/lookbook/pieces-${sheet}${detail && sheet === 1 ? "-detail" : ""}.webp")`,
    backgroundPosition: `${item * 50}% ${(index % 3) * 50}%`,
    backgroundSize: "300% 300%",
  };
}
