// The visitor puts a product first, and it goes over the others, as in the logo.
const row = document.querySelector(".row");
const list = row.querySelector("ul");
const status = document.querySelector("[role=status]");
const lessMotion = matchMedia("(prefers-reduced-motion: reduce)");
const TIMING = { duration: 700, easing: "cubic-bezier(.4,.1,.2,1)" };
const STEPS = Array.from({ length: 25 }, (_, step) => step / 24);
const titleOf = (item) => item.querySelector("h2").textContent;
const movements = () =>
  [...list.children].flatMap((item) =>
    item.getAnimations().filter((one) => !(one instanceof CSSTransition)),
  );

function label() {
  for (const item of list.children) {
    const isFirst = item === list.firstElementChild;
    const button = item.querySelector("button");
    button.textContent = isFirst ? "Is first" : "Put first";
    button.ariaLabel = `${button.textContent}: ${titleOf(item)}`;
    button.ariaDisabled = String(isFirst);
  }
}

/** The places of the products in the row, as the visitor sees them. */
function readPlaces() {
  const { left, top } = row.getBoundingClientRect();
  return new Map(
    [...list.children].map((item) => {
      const place = item.getBoundingClientRect();
      return [item, { x: place.left - left + row.scrollLeft, y: place.top - top }];
    }),
  );
}

/** Moves the products from their earlier places, and draws the band of the logo behind the first. */
function animate(first, before) {
  const after = readPlaces();
  for (const [item, { x, y }] of after) {
    const old = before.get(item);
    if (item !== first) {
      item.animate([{ translate: `${old.x - x}px ${old.y - y}px` }, { translate: "0" }], TIMING);
    }
  }
  const { x, y } = after.get(first);
  const old = before.get(first);
  const height = Math.min(90, 40 + (old.x - x) / 8);
  const path = STEPS.map((part) => ({
    x: (old.x - x) * (1 - part),
    y: (old.y - y) * (1 - part) - height * Math.sin(Math.PI * part),
  }));
  first.animate(
    path.map((one) => ({ translate: `${one.x}px ${one.y}px`, zIndex: 1 })),
    TIMING,
  );

  const band = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  band.setAttribute("class", "jump");
  band.style.left = `${x + first.offsetWidth / 2}px`;
  band.style.top = `${y + 20}px`;
  band.innerHTML = `<path pathLength="1" d="M${path.map((one) => `${one.x} ${one.y}`).join("L")}"/>`;
  list.before(band);
  band.firstChild.animate([{ strokeDasharray: "0 1" }, { strokeDasharray: "1 0" }], TIMING);
  band.animate(
    { opacity: [1, 0] },
    { delay: TIMING.duration, duration: 350, fill: "forwards" },
  ).onfinish = () => band.remove();
}

/** The place of the last click. A second click there is for the same product, which moved away. */
let last = { x: 0, y: 0 };
const isRepeat = ({ detail, clientX, clientY }) =>
  detail > 1 ||
  (detail === 1 && movements().length > 0 && Math.hypot(clientX - last.x, clientY - last.y) < 10);

list.addEventListener("mousedown", (event) => {
  // The focus stays on the product that the visitor selected.
  if (isRepeat(event)) event.preventDefault();
});
list.addEventListener("click", (event) => {
  const item = event.target.closest("button")?.closest("li");
  if (!item || item === list.firstElementChild || isRepeat(event)) return;
  last = { x: event.clientX, y: event.clientY };
  const before = readPlaces();
  for (const one of movements()) one.cancel();
  row.querySelector(".jump")?.remove();
  list.prepend(item);
  label();
  // The browser takes the focus away from an element that moves in the page.
  item.querySelector("button").focus({ preventScroll: true });
  status.textContent = `${titleOf(item)} is first now.`;
  row.scrollTo({ left: 0, behavior: lessMotion.matches ? "auto" : "smooth" });
  if (!lessMotion.matches) animate(item, before);
});

// Without this script, the row is a picture and has no buttons.
for (const item of list.children) {
  const button = document.createElement("button");
  button.type = "button";
  item.append(button);
}
label();
