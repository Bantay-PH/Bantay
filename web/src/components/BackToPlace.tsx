import { Link } from "react-router-dom";
import { t } from "../lib/i18n";

/* "← Back to <place>" for pages opened from an area-lookup dossier. Only
   follows lookup addresses (/place… or a town's /town/…), never an arbitrary URL. */
export function BackToPlace({ from, name }: { from: string | null; name: string }) {
  if (!from || !/^\/(place|town\/[a-z0-9-]+$)/.test(from)) return null;
  return (
    <Link to={from} state={{ returning: true }} className="btn back-to-place">
      {t("← Back to {name}", { name })}
    </Link>
  );
}
