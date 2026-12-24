(function () {
  var saved = null;
  try {
    saved = localStorage.getItem("novi-mock-theme");
  } catch (e) {}
  var theme = saved === "dark" || saved === "light" ? saved : "light";
  document.documentElement.setAttribute("data-theme", theme);

  var reduce = false;
  var staticMode = false;
  try {
    reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    staticMode = new URLSearchParams(location.search).has("static");
  } catch (e) {}
  if (reduce || staticMode) document.documentElement.classList.remove("motion");
  else document.documentElement.classList.add("motion");

  function paint() {
    var current = document.documentElement.getAttribute("data-theme") || "light";
    document.querySelectorAll("[data-theme-set]").forEach(function (button) {
      button.classList.toggle("on", button.getAttribute("data-theme-set") === current);
    });
  }

  function setTheme(next) {
    var style = document.createElement("style");
    style.appendChild(document.createTextNode("*,*::before,*::after{transition:none !important}"));
    document.head.appendChild(style);
    document.documentElement.setAttribute("data-theme", next);
    void document.body.offsetHeight;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        style.remove();
      });
    });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-theme-set]");
    if (!button) return;
    var next = button.getAttribute("data-theme-set");
    setTheme(next);
    try {
      localStorage.setItem("novi-mock-theme", next);
    } catch (e) {}
    paint();
  });
  paint();

  var riseSel = [
    ".ed > *",
    ".solo > *",
    ".sparse > *",
    ".about-hero > div:first-child > *",
    ".about-hero .hero-art",
    ".split-hero > div:first-child > *",
    ".link-stage",
    ".one-hero .one-mark",
    ".one-hero > div:last-child > *",
    ".grant-layout > div:first-child > *",
    ".grant-layout .specimen",
    ".record-hero > div:first-child > *",
    ".record-hero .specimen",
    ".chapters article",
    ".dir-group",
    ".doc-index a",
    ".spec-list article",
    ".holders article",
    ".pay-facts article",
    ".beats article",
    ".seq article",
    ".ink-band",
    ".role-empty > *",
    ".answer-spec > h2",
    ".answer-spec > .lead",
    ".answer-spec .specimen",
    ".legal-note",
    ".beta-close",
    ".later-note"
  ].join(",");

  var nodes = Array.prototype.slice.call(document.querySelectorAll(riseSel));
  nodes.forEach(function (el, i) {
    el.classList.add("rise");
    var delay = Math.min(i % 4, 3);
    if (delay) el.classList.add("d" + delay);
  });

  function showAll() {
    nodes.forEach(function (el) {
      el.classList.add("in");
    });
    document.querySelectorAll(".link-stage, .specimen, .one-mark").forEach(function (el) {
      el.classList.add("in");
    });
  }

  if (reduce || staticMode || !("IntersectionObserver" in window)) {
    showAll();
  } else {
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 }
    );
    nodes.forEach(function (el) {
      io.observe(el);
    });
  }

  var bar = document.getElementById("topbar");
  function onScroll() {
    if (bar) bar.classList.toggle("scrolled", window.scrollY > 8);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  var prod = document.getElementById("prodBtn");
  var mega = document.getElementById("mega");
  if (!prod || !mega) return;
  var hideTimer;
  function open() {
    clearTimeout(hideTimer);
    mega.classList.add("open");
    prod.setAttribute("aria-expanded", "true");
  }
  function close(delay) {
    hideTimer = setTimeout(function () {
      mega.classList.remove("open");
      prod.setAttribute("aria-expanded", "false");
    }, delay || 0);
  }
  prod.addEventListener("click", function (event) {
    event.preventDefault();
    if (mega.classList.contains("open")) close(0);
    else open();
  });
  prod.addEventListener("mouseenter", open);
  mega.addEventListener("mouseenter", open);
  mega.addEventListener("mouseleave", function () {
    close(160);
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") close(0);
  });
  document.addEventListener("click", function (event) {
    if (!mega.contains(event.target) && !prod.contains(event.target)) close(0);
  });
})();
