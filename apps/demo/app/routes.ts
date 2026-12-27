import { index, type RouteConfig, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("search", "routes/search.tsx"),
  route("rule", "routes/rule.ts"),
  route("products/:handle", "routes/product.tsx"),
  route("pictures/:file", "routes/picture.ts"),
  route("*", "routes/unknown.ts"),
] satisfies RouteConfig;
