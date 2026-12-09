/** Build-time prerender entry: renders public routes to HTML for crawlers. */
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import App from "./App";

export { PAGES, NOT_FOUND_META, APP_META, SITE_URL, SITE_NAME, OG_IMAGE } from "./seo/site";

export function render(url: string): string {
  return renderToString(
    <StaticRouter location={url}>
      <App />
    </StaticRouter>,
  );
}
