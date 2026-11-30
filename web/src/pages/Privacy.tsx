import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { analyticsLive, analyticsOptedOut, privacySignal, setAnalyticsOptOut } from "../lib/analytics";
import PAGES from "../lib/pages.json";

export function Privacy() {
  const [off, setOff] = useState(analyticsOptedOut);
  const signal = privacySignal();
  useEffect(() => {
    document.title = PAGES.privacy.title;
    window.scrollTo(0, 0);
  }, []);

  const toggle = () => {
    setAnalyticsOptOut(!off);
    setOff(!off);
  };

  const status = !analyticsLive()
    ? "Analytics only runs on bantayph.app, so it is not running here."
    : signal
      ? "Your browser sends a privacy signal (Global Privacy Control or Do Not Track), so analytics does not load for you."
      : off
        ? "You have opted out on this browser. Analytics will not load on your next visit."
        : "Analytics is on for this browser.";

  return (
    <div className="method privacy">
      <section className="page-section" style={{ paddingTop: 120 }}>
        <div className="eyebrow">Privacy</div>
        <h1 className="method-title">What this site collects</h1>
        <p className="lede wide">
          BANTAY has no accounts, no sign-ups and no ads. It counts visits so we can see which pages people use and what
          to improve. Nothing here is sold or used for advertising.
        </p>

        <div className="privacy-opt glass">
          <p className="mono">{status}</p>
          {analyticsLive() && !signal && (
            <button className="btn" onClick={toggle}>{off ? "Turn analytics back on" : "Opt out of analytics"}</button>
          )}
        </div>

        <h2>Visit statistics</h2>
        <p>
          The site uses Google Analytics, loaded through Google Tag Manager, to record pages viewed, the device and browser
          type, the approximate location (country and city, derived from your IP address, which Google Analytics does not
          store) and how you arrived. Advertising features are switched off, and Google signals and ad personalisation are not
          used. Map coordinates in area lookup links are removed before visit data is stored.
        </p>
        <p>
          In the European Economic Area, the UK and Switzerland, analytics cookies are not set; Google receives only
          anonymous pings without identifiers. If your browser sends Global Privacy Control or Do Not Track, or you opt out
          above, the analytics tag does not load at all. Opting out is remembered in this browser only.
        </p>

        <h2>Services your browser contacts</h2>
        <p>
          The site is hosted on GitHub Pages. Like any web server, it and the services below see your IP address and what is
          requested.
        </p>
        <ul>
          <li><b>EOX</b> (satellite imagery) and <b>Amazon Web Services</b> (elevation tiles) receive requests for the map
            tiles you view.</li>
          <li><b>Open-Meteo</b> receives a place's coordinates, rounded to about 100 m, when the{" "}
            <Link to="/place">area lookup</Link> fetches its rainfall history.</li>
          <li><b>Google</b> (Tag Manager and Analytics), as described above.</li>
        </ul>
        <p>Everything else, including hazard data and search, runs from files on this site and in your browser.</p>

        <h2>About this site</h2>
        <p>
          BANTAY is an independent project, not a government service. Hazard figures come from public data credited on
          each page and in the <Link to="/methodology">methodology</Link>.
        </p>
      </section>
    </div>
  );
}
