interface ImportMetaEnv {
  readonly VITE_PRIMROW_URL: string;
  readonly VITE_PRIMROW_KEY: string;
  /** The public address of the demo. Without it, a shared link has no picture. */
  readonly VITE_DEMO_URL?: string;
}
