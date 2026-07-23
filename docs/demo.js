// Drives each independent slideshow on the demo page — no dependencies,
// just show/hide .slide elements and keep the dots/buttons in sync.
document.querySelectorAll("[data-slideshow]").forEach((root) => {
  const slides = Array.from(root.querySelectorAll(".slide"));
  const dotsContainer = root.querySelector("[data-dots]");
  let current = slides.findIndex((s) => s.classList.contains("is-active"));
  if (current < 0) current = 0;

  slides.forEach((_, i) => {
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "slide-dot" + (i === current ? " is-active" : "");
    dot.setAttribute("aria-label", `Go to step ${i + 1}`);
    dot.addEventListener("click", () => show(i));
    dotsContainer.appendChild(dot);
  });

  function show(index) {
    current = (index + slides.length) % slides.length;
    slides.forEach((s, i) => s.classList.toggle("is-active", i === current));
    Array.from(dotsContainer.children).forEach((d, i) => d.classList.toggle("is-active", i === current));
  }

  root.querySelector("[data-prev]").addEventListener("click", () => show(current - 1));
  root.querySelector("[data-next]").addEventListener("click", () => show(current + 1));
});
