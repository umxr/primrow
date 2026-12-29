import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import logo from "../../../assets/logo.svg";
import { focusClickedButtons } from "./focus.ts";
import { InShopify } from "./in-shopify.tsx";
import { OutsideShopify } from "./outside.tsx";
import type { AppBridge } from "./server.ts";
import { SystemStatus } from "./status.tsx";
import "./style.css";

declare global {
  interface Window {
    shopify?: AppBridge;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element");

focusClickedButtons();
createRoot(root).render(
  <StrictMode>
    <main>
      <h1>{window.shopify ? "Primrow" : <img src={logo} alt="Primrow" />}</h1>
      <SystemStatus />
      {window.shopify ? <InShopify shopify={window.shopify} /> : <OutsideShopify />}
    </main>
  </StrictMode>,
);
