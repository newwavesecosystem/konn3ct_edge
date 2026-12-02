export interface AppBranding {
  appName: string;
  isKonn3ct: boolean;
  logoPath: string;
  iconPath: string;
  logoAlt: string;
}

/**
 * Resolves the active brand identity from NEXT_PUBLIC_APP_NAME (or an explicit override).
 * Uses the Konn3ct logo/icon when the app name is "konn3ct" (case-insensitive);
 * otherwise uses the Gov Conference logo.
 */
export function getAppBranding(rawAppName?: string | null): AppBranding {
  const appName = (rawAppName ?? process.env.NEXT_PUBLIC_APP_NAME ?? "konn3ct").trim() || "konn3ct";
  const isKonn3ct = appName.toLowerCase() === "konn3ct";
  return {
    appName,
    isKonn3ct,
    logoPath: isKonn3ct ? "/konn3ct_logo.png" : "/conference_logo.png",
    iconPath: isKonn3ct ? "/konn3ct-icon.png" : "/conference_logo.png",
    logoAlt: isKonn3ct ? "konn3ct" : appName,
  };
}
