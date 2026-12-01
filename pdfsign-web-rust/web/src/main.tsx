import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
// Base styles first, so page styles imported by components can override them.
import "./styles.css";
import "./sign.css";
import "./dashboard.css";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";

const root = document.getElementById("root")!;
const tree = (
  <React.StrictMode>
    <BrowserRouter>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </BrowserRouter>
  </React.StrictMode>
);

// Public pages ship prerendered HTML (SEO); hydrate them instead of re-rendering.
if (root.hasChildNodes()) ReactDOM.hydrateRoot(root, tree);
else ReactDOM.createRoot(root).render(tree);
