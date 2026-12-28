import type { BrandKey } from "./brandLogos";

export interface EquipmentItem {
  series: { zh: string; en: string };
  model: { zh: string; en: string };
  brand: BrandKey;
  code: string;
  tag: string;
  note: { zh: string; en: string };
}

// Illustrative example devices for the Tyndall 2.0 optical focus-scale viewfinder.
export const equipmentItems: EquipmentItem[] = [
  {
    series: { zh: "Example Laptop", en: "Example Laptop" },
    model: { zh: "Ultrabook 14", en: "Ultrabook 14" },
    brand: "apple",
    code: "M4",
    tag: "EDC",
    note: { zh: "示例轻薄笔记本电脑", en: "Illustrative daily thin-and-light laptop" },
  },
  {
    series: { zh: "Example Camera", en: "Example Camera" },
    model: { zh: "Mirrorless APS-C", en: "Mirrorless APS-C" },
    brand: "nikon",
    code: "CAM",
    tag: "OPTICS",
    note: { zh: "示例旅途随身相机", en: "Illustrative compact travel camera" },
  },
  {
    series: { zh: "Example Mini PC", en: "Example Mini PC" },
    model: { zh: "Homelab Node", en: "Homelab Node" },
    brand: "beelink",
    code: "LAB",
    tag: "HOMELAB",
    note: { zh: "示例低功耗自托管节点", en: "Illustrative low-power self-hosted node" },
  },
  {
    series: { zh: "Example Handheld", en: "Example Handheld" },
    model: { zh: "Console", en: "Console" },
    brand: "nintendo",
    code: "PLAY",
    tag: "PLAY",
    note: { zh: "示例掌上游戏设备", en: "Illustrative portable game console" },
  },
  {
    series: { zh: "Example Display", en: "Example Display" },
    model: { zh: "27\" 4K Monitor", en: "27\" 4K Monitor" },
    brand: "redmi",
    code: "4K",
    tag: "DISPLAY",
    note: { zh: "示例桌面 4K 显示器", en: "Illustrative 4K desk monitor" },
  },
  {
    series: { zh: "Example Tablet", en: "Example Tablet" },
    model: { zh: "Slate 11", en: "Slate 11" },
    brand: "samsung",
    code: "TAB",
    tag: "TABLET",
    note: { zh: "示例阅读与手写平板", en: "Illustrative reading & note-taking tablet" },
  },
];
