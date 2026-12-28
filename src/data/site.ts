/**
 * Central site identity, social links, RSS metadata, and optional service endpoints.
 * Edit this file (alongside `profile.ts`, `equipment.ts`, and `friends.ts`) to
 * personalize your Tyndall site without hunting through component templates.
 */
export const SITE = {
  author: "Your Name",
  siteName: "Your Name's Blog",
  defaultDomain: "example.com",
  email: "me@example.com",
  githubUsername: "example",
  appleMusicProfileUrl: "https://music.apple.com/",
  description: {
    zh: "Your Name · 缥缈，游荡，没有来路与归处。",
    en: "Your Name · Floating Or Hovering.",
  },
  socialLinks: [
    { name: "GitHub", iconKey: "github" as const, url: "https://github.com/example" },
    { name: "Twitter", iconKey: "twitter" as const, url: "https://example.com/social" },
    { name: "Telegram", iconKey: "telegram" as const, url: "https://example.com/contact" },
    { name: "Email", iconKey: "mail" as const, url: "mailto:me@example.com" },
  ],
  /**
   * Optional embedded résumé modal on the homepage Focus card.
   * Leave URLs empty to hide the modal button cleanly.
   */
  cv: {
    zhUrl: import.meta.env.PUBLIC_CV_URL_ZH || "",
    enUrl: import.meta.env.PUBLIC_CV_URL_EN || "",
    host: "cv.example.com",
    zhTitle: "Your Name — 中文履历",
    enTitle: "Your Name — English CV",
  },
  rss: {
    title: "Your Name",
    zhDescription: "缥缈，游荡，没有来路与归处。",
    enDescription: "Floating or Hovering, with no origin and no destination.",
    webMaster: "me@example.com",
    // Optional follow.is ownership verification IDs (leave blank if unused)
    zhFeedId: "",
    enFeedId: "",
    followUserId: "",
  },
  endpoints: {
    travelImageBase: import.meta.env.PUBLIC_TRAVEL_IMAGE_BASE || "/examples",
    opdsUrl: import.meta.env.PUBLIC_OPDS_URL || "/examples/books.xml",
    booksBase: import.meta.env.PUBLIC_BOOKS_BASE || "/examples",
    bookmarkApi: import.meta.env.PUBLIC_BOOKMARK_API || "",
    serverApi: import.meta.env.PUBLIC_SERVER_API || "",
  },
} as const;
