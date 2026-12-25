import type { RatingConfig } from "../types.js";
import { BradleyTerryModel } from "./bradley-terry.js";
import { EloModel } from "./elo.js";
import type { RatingModel } from "./types.js";

/** Instantiate the rating model selected by config.rating.model. */
export function createRatingModel(config: RatingConfig): RatingModel {
  switch (config.model) {
    case "bradley-terry":
      return new BradleyTerryModel(config);
    case "elo":
      return new EloModel(config);
  }
}

export { BradleyTerryModel, createBradleyTerryModel } from "./bradley-terry.js";
export { createEloModel, EloModel } from "./elo.js";
export type { RatingModel, RatingReplayContext } from "./types.js";
