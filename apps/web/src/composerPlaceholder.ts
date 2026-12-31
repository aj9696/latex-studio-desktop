import { msg } from "gt-react";

export const DEFAULT_COMPOSER_PLACEHOLDER = import.meta.env.VITE_STUDIO_VERSION
  ? msg("Ask about your paper or describe an edit…")
  : msg("Ask anything. @ files, $ skills, / commands");
