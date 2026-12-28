// The visitor puts a product first, and it goes over the others, as in the logo.
const row = document.querySelector(".row");
const list = row.querySelector("ul");
const status = document.querySelector("[role=status]");
const stands = matchMedia("(prefers-reduced-motion: reduce)");
const titleOf = (item) => item.querySelector("h2").textContent;

function label() {
  for (const item of list.children) {
    const isFirst = item === list.firstElementChild;
    const title = document.createElement("span");
    title.className = "hidden";
    title.textContent = isFirst ? titleOf(item) : ` ${titleOf(item)} `;
    const button = item.querySelector("button");
    button.replaceChildren(...(isFirst ? [title, " Is first"] : ["Put", title, " first"]));
    button.ariaDisabled = String(isFirst);
  }
}

/** Draws the band of the logo from the old place to the first one, and moves the products. */
function animate(item, before) {
  const from = before.get(item) - item.offsetLeft;
  const height = Math.min(90, 40 + from / 8);
  const timing = { duration: 700, easing: "cubic-bezier(.4,.1,.2,1)" };
  for (const one of list.children) {
    const x = before.get(one) - one.offsetLeft;
    if (one !== item) one.animate([{ translate: `${x}px` }, { translate: "0" }], timing);
  }
  item.style.zIndex = 1;
  const steps = Array.from({ length: 25 }, (_, step) => {
    const part = step / 24;
    return { translate: `${from * (1 - part)}px ${-height * Math.sin(Math.PI * part)}px` };
  });
  item.animate(steps, timing).finished.finally(() => {
    item.style.zIndex = "";
  });

  const middle = item.offsetWidth / 2;
  const path = steps.map((_, step) => {
    const part = step / 24;
    return `${middle + from * (1 - part)} ${30 - (height + 30) * Math.sin(Math.PI * part)}`;
  });
  const jump = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  jump.setAttribute("class", "jump");
  jump.innerHTML = `<path pathLength="1" d="M${path.join("L")}"/>`;
  list.before(jump);
  const { left, top } = list.getBoundingClientRect();
  const base = row.getBoundingClientRect();
  jump.style.left = `${left - base.left + row.scrollLeft}px`;
  jump.style.top = `${top - base.top}px`;
  jump.firstChild.animate([{ strokeDasharray: "0 1" }, { strokeDasharray: "1 0" }], timing);
  jump
    .animate({ opacity: [1, 0] }, { delay: timing.duration, duration: 350, fill: "forwards" })
    .finished.finally(() => jump.remove());
}

list.addEventListener("click", ({ target }) => {
  const item = target.closest("button")?.closest("li");
  if (!item || item === list.firstElementChild) return;
  const before = new Map([...list.children].map((one) => [one, one.offsetLeft]));
  list.prepend(item);
  label();
  // The browser takes the focus away from an element that moves in the page.
  item.querySelector("button").focus({ preventScroll: true });
  status.textContent = `${titleOf(item)} is first now.`;
  row.scrollTo({ left: 0, behavior: stands.matches ? "auto" : "smooth" });
  if (!stands.matches) animate(item, before);
});

// Without this script, the row is a picture and has no buttons.
for (const item of list.children) {
  const button = document.createElement("button");
  button.type = "button";
  item.append(button);
}
label();
