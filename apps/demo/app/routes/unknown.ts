import { data } from "react-router";

/** Without this route, the server writes the full address of the visitor into its log. */
export const loader = () => {
  throw data(null, { status: 404 });
};
export default () => null;
