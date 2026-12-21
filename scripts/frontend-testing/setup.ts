import { cleanup } from "@testing-library/react";
import { getI18n, setI18n } from "react-i18next";
import { afterAll, afterEach, beforeEach, vi } from "vitest";

import { stubFrontendFetch } from "./boundaries";

const initialI18n = getI18n();
const initialAttributes = new Map<string, string | null>();
if (typeof document !== "undefined") {
  for (const name of ["lang", "data-theme", "data-design-theme"]) {
    initialAttributes.set(name, document.documentElement.getAttribute(name));
  }
}

function restoreDocument(): void {
  for (const [name, original] of initialAttributes) {
    if (original === null) document.documentElement.removeAttribute(name);
    else document.documentElement.setAttribute(name, original);
  }
}

// Block requests during module evaluation as well as during individual cases.
stubFrontendFetch();

beforeEach(() => {
  stubFrontendFetch();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  try {
    cleanup();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    stubFrontendFetch();
    setI18n(initialI18n);
    restoreDocument();
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
});
