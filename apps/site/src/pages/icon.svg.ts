import icon from "../../../../assets/icon.svg?raw";

export const GET = () => new Response(icon, { headers: { "content-type": "image/svg+xml" } });
