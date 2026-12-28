/**
 * Header behavior module
 * Handles header scroll hide/show, mobile menu, and "More" dropdown
 */
import { navigate } from "astro:transitions/client";

// 全局状态
let pageListeners = new AbortController();
let initialized = false;
let lastScrollY = 0;
let ticking = false;
let scrollPositionNeedsSync = false;
const scrollThreshold = 100;

/**
 * 初始化"更多"下拉菜单
 */
function setupMoreDropdown() {
  const dropdown = document.querySelector(".nav-more-dropdown");
  if (!dropdown) return;
  const toggle = dropdown.querySelector(".more-toggle");
  if (!toggle) return;

  const setOpen = (open: boolean) => {
    dropdown.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  const close = () => setOpen(false);

  toggle.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    const willOpen = !dropdown.classList.contains("is-open");
    if (willOpen) {
      const langDropdown = document.querySelector(".lang-dropdown");
      if (langDropdown?.classList.contains("is-open")) {
        langDropdown.classList.remove("is-open");
        langDropdown.querySelector(".dropdown-toggle")?.setAttribute("aria-expanded", "false");
      }
    }
    setOpen(willOpen);
  }, { signal: pageListeners.signal });

  document.addEventListener("click", (e) => {
    if (!dropdown.contains(e.target as Node)) {
      close();
    }
  }, { signal: pageListeners.signal });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && dropdown.classList.contains("is-open")) {
      close();
      (toggle as HTMLElement).focus();
    }
  }, { signal: pageListeners.signal });
}

/**
 * 更新导航链接的激活状态
 */
function updateActiveNavLink() {
  const currentPath = normalizePath(window.location.pathname);
  const navLinks = document.querySelectorAll(".nav-links .link");

  navLinks.forEach((link) => {
    const href = link.getAttribute("href");
    if (!href) return;

    const normalizedHref = normalizePath(href);
    const isExactMatch = normalizedHref === currentPath;
    const isPrefixMatch =
      normalizedHref !== "/" &&
      normalizedHref !== "/en" &&
      currentPath.startsWith(`${normalizedHref}/`);

    if (isExactMatch || isPrefixMatch) {
      link.classList.add("active");
    } else {
      link.classList.remove("active");
    }
  });

  const moreDropdown = document.querySelector(".nav-more-dropdown");
  const moreItems = document.querySelectorAll(".more-menu .more-item");
  let hasActiveMore = false;

  moreItems.forEach((item) => {
    const href = item.getAttribute("href");
    if (!href) return;
    const normalizedHref = normalizePath(href);
    const isMatch =
      normalizedHref === currentPath ||
      (normalizedHref !== "/" &&
        normalizedHref !== "/en" &&
        currentPath.startsWith(`${normalizedHref}/`));
    item.classList.toggle("is-active", isMatch);
    if (isMatch) hasActiveMore = true;
  });

  if (moreDropdown) {
    moreDropdown.classList.toggle("has-active", hasActiveMore);
  }
}

function normalizePath(path: string) {
  if (!path) return "/";
  if (path === "/") return "/";

  return path.replace(/\/+$/, "") || "/";
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;

  const tagName = target.tagName.toLowerCase();
  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    return true;
  }

  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

function collectHeaderNavTargets() {
  const links = document.querySelectorAll<HTMLAnchorElement>(
    ".nav-links .link[href], .more-menu .more-item[href]",
  );
  const targets: Array<{ href: string; normalizedPath: string }> = [];
  const seen = new Set<string>();

  links.forEach((link) => {
    try {
      const path = new URL(link.href, window.location.origin).pathname;
      const normalizedPath = normalizePath(path);
      if (seen.has(normalizedPath)) return;

      seen.add(normalizedPath);
      targets.push({ href: link.href, normalizedPath });
    } catch (e) {
      // 忽略无效 URL
    }
  });

  return targets;
}

function resolveCurrentNavIndex(targets: Array<{ href: string; normalizedPath: string }>) {
  const currentPath = normalizePath(window.location.pathname);
  let bestIndex = -1;
  let bestScore = -1;

  targets.forEach((target, index) => {
    const navPath = target.normalizedPath;
    const isExactMatch = currentPath === navPath;
    const isPrefixMatch =
      navPath !== "/" &&
      navPath !== "/en" &&
      currentPath.startsWith(`${navPath}/`);

    if (!isExactMatch && !isPrefixMatch) return;

    if (navPath.length > bestScore) {
      bestScore = navPath.length;
      bestIndex = index;
    }
  });

  return bestIndex;
}

function switchHeaderByDirection(direction: 1 | -1) {
  const targets = collectHeaderNavTargets();
  if (targets.length === 0) return;

  const currentIndex = resolveCurrentNavIndex(targets);
  const startIndex =
    currentIndex === -1 ? (direction === 1 ? -1 : 0) : currentIndex;
  const nextIndex = (startIndex + direction + targets.length) % targets.length;
  const nextTarget = targets[nextIndex];
  if (!nextTarget) return;

  if (normalizePath(window.location.pathname) === nextTarget.normalizedPath) {
    return;
  }

  navigateWithTransition(nextTarget.href);
}

function switchLanguageByShortcut() {
  const target = document.querySelector<HTMLAnchorElement>(
    ".lang-dropdown .dropdown-menu a.dropdown-item[href]",
  );
  if (!target) return;

  navigateWithTransition(target.href);
}

function toggleThemeByShortcut() {
  const btn = document.getElementById("themeToggleBtn");
  if (!(btn instanceof HTMLButtonElement)) return;

  btn.click();
}

function navigateWithTransition(href: string) {
  try {
    const result = navigate(href) as unknown;
    if (
      result &&
      typeof (result as Promise<void>).catch === "function"
    ) {
      (result as Promise<void>).catch(() => {
        window.location.assign(href);
      });
    }
  } catch {
    window.location.assign(href);
  }
}

function initKeyboardShortcuts() {
  const keyboardShortcutHandler = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      isEditableTarget(event.target)
    ) {
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      switchHeaderByDirection(-1);
      return;
    }

    if (event.key === "ArrowRight") {
      event.preventDefault();
      switchHeaderByDirection(1);
      return;
    }

    const key = event.key.toLowerCase();
    if (key === "l") {
      event.preventDefault();
      switchLanguageByShortcut();
      return;
    }

    if (key === "t") {
      event.preventDefault();
      toggleThemeByShortcut();
    }
  };

  document.addEventListener("keydown", keyboardShortcutHandler, { signal: pageListeners.signal });
}

/**
 * 初始化移动端菜单
 */
function initMobileMenu() {
  const header = document.querySelector("header");
  if (!header) return;

  const menuToggle = header.querySelector("#menu-toggle");
  const navLinks = header.querySelector(".nav-links");
  const controls = header.querySelector(".controls");
  const dropdown = document.getElementById("mobile-dropdown");
  const navContent = header.querySelector(".nav-content");

  if (!menuToggle || !navLinks || !controls || !dropdown || !navContent) return;

  const mq = window.matchMedia("(max-width: 768px)");

  const restoreNavPlacement = () => {
    if (navLinks.parentElement !== navContent || navLinks.nextElementSibling !== controls) {
      navContent.insertBefore(navLinks, controls);
    }
  };

  const openMenu = () => {
    header.classList.add("is-menu-open");
    buildMobileMenu();
    dropdown.classList.add("open");
    dropdown.setAttribute("aria-hidden", "false");
    menuToggle.setAttribute("aria-expanded", "true");
  };

  const closeMenu = () => {
    header.classList.remove("is-menu-open");
    restoreNavPlacement();
    dropdown.classList.remove("open");
    dropdown.setAttribute("aria-hidden", "true");
    menuToggle.setAttribute("aria-expanded", "false");
    dropdown.innerHTML = "";
  };

  const buildMobileMenu = () => {
    dropdown.innerHTML = "";

    // 克隆导航链接
    const navLinksClone = navLinks.cloneNode(true) as HTMLElement;

    // 移除桌面端的下拉菜单项和分隔符
    const desktopDropdown = navLinksClone.querySelector(".nav-more-dropdown");
    const separator = navLinksClone.querySelector(".nav-separator");
    if (desktopDropdown) desktopDropdown.remove();
    if (separator) separator.remove();

    // 创建"更多"按钮
    const moreLi = document.createElement("li");
    const moreToggle = document.createElement("button");
    moreToggle.className = "link mobile-more-toggle";
    moreToggle.setAttribute("aria-expanded", "false");
    moreToggle.setAttribute("type", "button");

    const moreText =
      header.querySelector(".more-toggle")?.textContent?.trim() || "More";

    moreToggle.innerHTML = `
      <span class="more-text">${moreText}</span>
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" class="dropdown-icon">
        <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    moreLi.appendChild(moreToggle);
    navLinksClone.appendChild(moreLi);
    dropdown.appendChild(navLinksClone);

    // 创建折叠内容区域
    const moreContent = document.createElement("div");
    moreContent.className = "mobile-more-content";

    const moreMenu = header.querySelector(".more-menu");
    if (moreMenu) {
      const moreItems = moreMenu.querySelectorAll(".more-item");
      const currentPath = window.location.pathname;

      moreItems.forEach((item) => {
        const link = document.createElement("a");
        const itemHref = (item as HTMLAnchorElement).href;
        link.href = itemHref;
        link.className = "link";
        link.textContent = item.textContent?.replace(/\s+/g, " ").trim() || "";

        // 根据当前 URL 实时判断 active 状态，而不是从桌面端复制
        try {
          const itemPath = new URL(itemHref).pathname;
          if (currentPath.startsWith(itemPath) && itemPath !== "/" && itemPath !== "/en/") {
            link.classList.add("active");
          }
        } catch (e) {
          // 忽略无效 URL
        }

        moreContent.appendChild(link);
      });
    }

    dropdown.appendChild(moreContent);

    // 绑定折叠切换事件
    moreToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      const isExpanded = moreToggle.getAttribute("aria-expanded") === "true";
      moreToggle.setAttribute("aria-expanded", (!isExpanded).toString());
      moreContent.classList.toggle("open");
    });
  };

  const ensurePlacement = () => {
    if (!mq.matches) {
      if (header.classList.contains("is-menu-open")) {
        closeMenu();
      }
      restoreNavPlacement();
    } else if (!header.classList.contains("is-menu-open")) {
      restoreNavPlacement();
    }
  };

  // 创建新的事件处理器
  const menuClickHandler = () => {
    header.classList.contains("is-menu-open") ? closeMenu() : openMenu();
  };

  const outsideClickHandler = (e: MouseEvent) => {
    if (!header.classList.contains("is-menu-open")) return;
    const target = e.target as HTMLElement;
    if (!dropdown.contains(target) && !menuToggle.contains(target)) {
      closeMenu();
    }
  };

  menuToggle.addEventListener("click", menuClickHandler, { signal: pageListeners.signal });
  document.addEventListener("click", outsideClickHandler, { signal: pageListeners.signal });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && header.classList.contains("is-menu-open")) {
      closeMenu();
      (menuToggle as HTMLElement).focus();
    }
  }, { signal: pageListeners.signal });

  mq.addEventListener("change", ensurePlacement, { signal: pageListeners.signal });
  ensurePlacement();
}

/**
 * 处理滚动事件 - 自动隐藏/显示 header
 */
function handleScroll() {
  if (!ticking) {
    // Read in the scroll event before queuing style writes; never force a
    // scroll-position read from astro:after-swap while the new DOM is dirty.
    const currentScrollY = window.scrollY;
    window.requestAnimationFrame(() => {
      ticking = false;
      if (scrollPositionNeedsSync) {
        lastScrollY = currentScrollY;
        scrollPositionNeedsSync = false;
      }
      const pathname = window.location.pathname;
      const isHomePage = pathname === "/" || pathname === "/en/" || pathname === "/en";
      const header = document.querySelector("header");
      if (!header) return;

      // 首页始终显示 header
      if (isHomePage) {
        header.classList.remove("header-hidden");
        dispatchHeaderVisibilityEvent(true);
        lastScrollY = currentScrollY;
        return;
      }

      if (currentScrollY < scrollThreshold) {
        header.classList.remove("header-hidden");
        dispatchHeaderVisibilityEvent(true);
      } else {
        if (currentScrollY > lastScrollY) {
          header.classList.add("header-hidden");
          dispatchHeaderVisibilityEvent(false);
        } else if (currentScrollY < lastScrollY) {
          header.classList.remove("header-hidden");
          dispatchHeaderVisibilityEvent(true);
        }
      }

      lastScrollY = currentScrollY;
    });

    ticking = true;
  }
}

/**
 * 分发 header 可见性变化事件
 */
function dispatchHeaderVisibilityEvent(isVisible: boolean) {
  const event = new CustomEvent("header-visibility-change", {
    detail: { isVisible },
  });
  window.dispatchEvent(event);
}

/**
 * 初始化滚动监听器
 */
function initScrollListener() {
  lastScrollY = window.scrollY;
  window.addEventListener("scroll", handleScroll, { passive: true });
}

/**
 * 初始化 header 所有功能
 */
function initializeHeader() {
  // Release listeners holding the previous page's DOM, including matchMedia.
  pageListeners.abort();
  pageListeners = new AbortController();
  updateActiveNavLink();
  setupMoreDropdown();
  initMobileMenu();
  initKeyboardShortcuts();
}

/**
 * 关闭移动端菜单（用于页面切换时）
 */
function closeMobileMenuOnNavigate() {
  const header = document.querySelector("header");
  const dropdown = document.getElementById("mobile-dropdown");
  const menuToggle = document.getElementById("menu-toggle");

  if (header && dropdown && menuToggle) {
    header.classList.remove("is-menu-open");
    dropdown.classList.remove("open");
    dropdown.setAttribute("aria-hidden", "true");
    menuToggle.setAttribute("aria-expanded", "false");
    dropdown.innerHTML = "";
  }
}

/**
 * 主入口函数
 */
export function initHeaderBehavior() {
  if (initialized) return;
  initialized = true;
  // 立即执行或等待 DOM 加载
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      initScrollListener();
      initializeHeader();
    }, { once: true });
  } else {
    initScrollListener();
    initializeHeader();
  }

  // 页面切换前：关闭移动端菜单（解决 persist 导致菜单状态保留的问题）
  document.addEventListener("astro:before-swap", () => {
    scrollPositionNeedsSync = true;
    closeMobileMenuOnNavigate();
    pageListeners.abort();
  });

  // 页面切换后重新初始化
  document.addEventListener("astro:after-swap", () => {
    initializeHeader();
  });
}
