// Shared by local-photo and R2 galleries. Astro bundles this module once.
const observers = new Map<HTMLElement, IntersectionObserver>();

function initTravelRolls() {
  document.querySelectorAll("[data-roll]").forEach((roll) => {
    if (!(roll instanceof HTMLElement) || observers.has(roll)) return;

    const screens = Array.from(roll.querySelectorAll("[data-screen]"));
    const visibility = new Map<Element, number>();
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        visibility.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0);
      });
      // Callbacks only contain changed entries; retain other visible screens.
      const active = screens.reduce<Element | undefined>((best, screen) => {
        const ratio = visibility.get(screen) ?? 0;
        return ratio > (best ? visibility.get(best) ?? 0 : 0) ? screen : best;
      }, undefined);
      if (active) {
        screens.forEach((screen) => screen.classList.toggle("is-active", screen === active));
      }
    }, {
      root: roll,
      threshold: [0, 0.55, 0.72],
    });

    screens.forEach((screen) => observer.observe(screen));
    observers.set(roll, observer);
  });
}

initTravelRolls();
document.addEventListener("astro:page-load", initTravelRolls);
document.addEventListener("astro:before-swap", () => {
  observers.forEach((observer) => observer.disconnect());
  observers.clear();
});
