/* Plain-language explanations for the methodology page. Keys are the exact
   labels the model report uses (metrics, table columns, rows), plus a few
   phrases used in the prose. */
export interface Gloss { head?: string; tip: string }

const AUC: Gloss = { head: "ROC AUC", tip: "How well the score ranks days that came before an eruption above quiet days. 0.5 is a coin toss; 1.0 separates them perfectly." };
const AP: Gloss = { head: "Average precision", tip: "Across every warning threshold, how often a flagged day really was followed by an eruption. It rewards getting the rare eruption days right; a random guess scores about the share of eruption days." };
const BRIER: Gloss = { head: "Brier score", tip: "The average squared gap between the forecast probability and what happened (1 if an eruption followed, 0 if not). Lower is better; 0 is perfect." };
const PREC_EL: Gloss = { head: "Precision at Elevated", tip: "Of all days scored 40 or more, the share that were followed by an eruption within 30 days." };
const ONSETS_FLAGGED: Gloss = { head: "Onsets flagged", tip: "Eruptions where the index reached the Elevated band (40 or more) at some point in the 14 days before they began." };
const QUIET_FLAGGED: Gloss = { head: "False alarms", tip: "The share of days with no eruption in the next 30 days that still scored 40 or more." };

export const GLOSSARY: Record<string, Gloss> = {
  // metrics
  "ROC AUC": AUC,
  "Average precision": AP,
  "Avg precision": AP,
  "Brier score": BRIER,
  "Brier": BRIER,
  "Log loss": { head: "Log loss", tip: "Like the Brier score, but it punishes confident wrong forecasts far harder. Lower is better." },
  "Eruption onsets tested": { tip: "Separate eruption starts in the test period, each forecast by a model that never saw it." },
  "Onsets flagged ≥ Elevated within 14 days": ONSETS_FLAGGED,
  "Onsets flagged": ONSETS_FLAGGED,
  "Median lead time (flagged onsets)": { head: "Lead time", tip: "For the eruptions that were flagged, the typical number of days between the index first entering the Elevated band and the eruption starting." },
  "Eruption followed an Elevated score": PREC_EL,
  "Precision @ Elevated": PREC_EL,
  "Quiet days scored ≥ Elevated": QUIET_FLAGGED,
  "Quiet days flagged": QUIET_FLAGGED,
  "Eruption followed a High score": { head: "Precision at High", tip: "Of all days scored 60 or more, the share that were followed by an eruption within 30 days." },
  "Quiet days scored ≥ High": { head: "False alarms at High", tip: "The share of days with no eruption in the next 30 days that still scored 60 or more." },
  "Onsets preceded by a High score (30 days)": { tip: "Eruptions where the index reached the High band (60 or more) in the 30 days before they began." },
  "positive rate": { head: "Positive rate", tip: "The share of days that were followed by an eruption within the horizon. The rarer the event, the harder every score is to earn." },
  "C": { head: "Regularisation strength", tip: "How strongly the logistic model's coefficients are pulled toward zero. Smaller C means stronger pull, which guards against over-fitting a small data set." },
  "days": { tip: "Volcano-days with a PHIVOLCS bulletin in the test data." },

  // approaches compared
  "Full model": { tip: "The published index: long-term background, today's bulletin signals and recent activity, from two models averaged." },
  "Long-term background only": { tip: "Each volcano's historical eruption rate and nothing else. The index has to beat this to show today's signals add information." },
  "Background rate only": { tip: "Each volcano's historical eruption rate and nothing else. The index has to beat this to show today's signals add information." },
  "PHIVOLCS alert level only": { tip: "Only the official alert level. A fair test of whether the index adds anything to PHIVOLCS's own assessment." },
  "Alert level only": { tip: "Only the official alert level. A fair test of whether the index adds anything to PHIVOLCS's own assessment." },
  "Recent eruptions only (persistence)": { tip: "Assumes a volcano that erupted recently will erupt again soon. Hard to beat for a restless volcano like Mayon." },
  "Persistence (recent eruptions)": { tip: "Assumes a volcano that erupted recently will erupt again soon. Hard to beat for a restless volcano like Mayon." },
  "Alert level + persistence": { tip: "The official alert level plus recent eruptions: roughly what an informed observer would use without the instrument readings." },
  "Instrument signals only (no alert level, no eruption history)": { tip: "Earthquake counts, tremor, sulfur dioxide, plume height and ground deformation alone: what the instruments say, without the alert level or the volcano's history." },
  "Full model without regional earthquakes": { tip: "The full model minus nearby tectonic earthquakes, to test whether they help." },

  // model families
  "Logistic regression": { tip: "A weighted sum of the signals turned into a probability. Easy to read: each signal gets one coefficient." },
  "Logistic + per-volcano baselines": { tip: "Adds a separate starting level for each volcano, so a busy volcano is not judged by a quiet one's normal." },
  "Gradient-boosted trees": { tip: "Many small decision trees, each correcting the errors of the last. They can pick up combinations, such as tremor together with rising sulfur dioxide." },
  "Gradient-boosted trees + per-volcano baselines": { tip: "The tree model with a separate starting level for each volcano." },
  "Blend of both (chosen)": { tip: "The average of the logistic and tree models' probabilities. It beat either model alone on every out-of-sample measure." },

  // horizons
  "7 days": { tip: "Forecasting whether an eruption starts within the next week. Fewer positive days, so it is the hardest test." },
  "14 days": { tip: "Forecasting whether an eruption starts within the next two weeks." },
  "30 days": { tip: "Forecasting whether an eruption starts within the next 30 days: the horizon the published index uses, balancing notice and skill." },

  // events table
  "Peak score in prior 30 days": { tip: "The highest index value in the 30 days before the eruption began." },
  "Alert level the day before": { tip: "The PHIVOLCS alert level in force the day before onset, for comparison." },
  "Lead time": { tip: "How many days before an eruption began the index first entered the Elevated band (40 or more) and stayed there." },
  "Flagged": { tip: "Yes if the index reached the Elevated band (40 or more) within the 14 days before onset." },
  "Effect on odds (per unit)": { head: "Effect on odds", tip: "How the eruption odds change when this signal rises by one unit, with the others held fixed. 1.50× means 50% higher odds; 0.80× means 20% lower." },

  // prose
  "baseline": { head: "Trailing baseline", tip: "The volcano's own average over the previous six months. Signals are measured as departures from it, so each volcano is judged against its own normal." },
  "regularised logistic regression": { head: "Regularised logistic regression", tip: "A weighted sum of the signals turned into a probability, with a penalty that shrinks the weights toward zero so that a rare signal cannot dominate a small data set." },
  "gradient-boosted decision trees": { head: "Gradient-boosted trees", tip: "Many small decision trees, each correcting the errors of the last. They can pick up combinations, such as tremor together with rising sulfur dioxide." },
  "out-of-sample": { head: "Out-of-sample", tip: "Scored only on data the model was not fitted on, which is how it performs on a new day." },
  "odds": { head: "Odds", tip: "Probability divided by its complement: a 50% chance is odds of 1 to 1. Doubling those odds gives about a 67% chance." },
  "bands": { head: "Score bands", tip: "Low below 20, Guarded 20 to 40, Elevated 40 to 60, High 60 to 80, Very high 80 and above. The band edges correspond to roughly 2%, 10%, 30% and 60% chances of an eruption within 30 days." },
  "leave-one-out": { head: "Leave-one-out testing", tip: "The model is refitted without one volcano-year, scored on that year, and the process repeated for every year, so no test day was ever seen in training." },
  "ROC curve": { tip: "Detection rate against false-alarm rate as the warning threshold moves from 100 down to 0. The more the curve bows toward the top left, the better." },
  "Calibration": { tip: "Whether stated probabilities come true at the stated rate: of the days scored at 20%, about one in five should be followed by an eruption." },
  "Reasenberg–Jones": { head: "Reasenberg–Jones model", tip: "A standard aftershock forecast. Aftershocks die away over time and follow the usual mix of sizes, so the chance of a large one can be computed from the mainshock's magnitude and the time since it." },
  "Atkinson & Wald (2007)": { head: "Intensity prediction", tip: "An equation that estimates shaking intensity (Modified Mercalli scale) from magnitude, depth and distance, fitted to thousands of felt reports." },
  "finite-rupture distance": { head: "Finite-rupture distance", tip: "Large earthquakes break faults tens to hundreds of kilometres long, so distance is measured to a rupture of realistic length rather than to the epicentre alone." },
  "forward test": { head: "Forward test", tip: "Built on earthquakes up to 1999 and checked, unchanged, against what happened from 2000 onward." },
  "IBTrACS": { head: "IBTrACS", tip: "NOAA's archive of every tropical cyclone's position and strength, merged from the world's warning agencies, including PAGASA and the Japan Meteorological Agency for this region." },
  "ρ": { head: "Spearman's ρ", tip: "Rank correlation: 1 means places were ranked in exactly the order of what later happened; 0 means no relation." },
  "UP NOAH": { head: "UP NOAH hazard maps", tip: "Flood, storm-surge and landslide maps from the University of the Philippines' Project NOAH, built from LiDAR and IfSAR elevation data and hazard modelling." },
  "Fixed thresholds": { head: "Fixed thresholds", tip: "Each level comes from set cut-offs on the hazard maps, for example the share of a city's land that floods more than 0.5 m in a 100-year rain, not from a fitted model." },
};
