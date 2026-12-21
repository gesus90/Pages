import { render, renderHook } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createContext, useContext, useEffect } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import {
  createMemoryRouter,
  createStaticHandler,
  createStaticRouter,
  StaticRouterProvider,
} from "react-router";
import { RouterProvider } from "react-router/dom";

import { createI18n } from "@/app/lib/i18n";
import { STANDARD_ACTIVE_DESIGN_THEME } from "@/definition/DesignTheme";
import { DEFAULT_USER_SETTINGS } from "@/definition/Settings";

import type { RootData } from "@/app/lib/root-data";
import type { RenderHookResult, RenderResult } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";

const PageContent = createContext<ReactNode>(null);

interface RenderOptions {
  readonly route?: string;
  readonly language?: RootData["language"];
  readonly theme?: RootData["theme"];
}

interface WrapperProps {
  readonly children: ReactNode;
}

function rootData(options: RenderOptions): RootData {
  return {
    language: options.language ?? DEFAULT_USER_SETTINGS.language,
    theme: options.theme ?? DEFAULT_USER_SETTINGS.theme,
    designTheme: STANDARD_ACTIVE_DESIGN_THEME,
    draftOwnerId: null,
  };
}

// The router stays mounted when Testing Library replaces the rendered children.
function CurrentPage(): ReactNode {
  return useContext(PageContent);
}

function createWrapper(
  options: RenderOptions,
): (props: WrapperProps) => ReactElement {
  const root = rootData(options);
  const i18n = createI18n(root.language);
  document.documentElement.lang = root.language;
  document.documentElement.dataset.theme = root.theme;
  document.documentElement.dataset.designTheme = root.designTheme.id;
  const router = createMemoryRouter(
    [{ id: "root", path: "*", Component: CurrentPage, loader: () => root }],
    {
      initialEntries: [options.route ?? "/"],
      hydrationData: { loaderData: { root } },
    },
  );

  return function Wrapper({ children }: WrapperProps): ReactElement {
    useEffect(() => () => router.dispose(), []);
    return (
      <I18nextProvider i18n={i18n}>
        <PageContent value={children}>
          <RouterProvider router={router} />
        </PageContent>
      </I18nextProvider>
    );
  };
}

/** Mounts a component with an isolated router, translations and input session. */
export function renderFrontend(
  element: ReactElement,
  options: RenderOptions = {},
): RenderResult & { user: UserEvent } {
  const user = userEvent.setup();
  const result: RenderResult = render(element, {
    wrapper: createWrapper(options),
  });
  return { ...result, user };
}

/** Renders a hook in the same document and router context as a component. */
export function renderFrontendHook<Result, Props = void>(
  callback: (props: Props) => Result,
  options: RenderOptions & { initialProps?: Props } = {},
): RenderHookResult<Result, Props> {
  return renderHook(callback, {
    initialProps: options.initialProps,
    wrapper: createWrapper(options),
  });
}

/** Renders a complete document with a static data router and no browser APIs. */
export async function renderFrontendSsr(
  element: ReactElement,
  options: RenderOptions = {},
): Promise<string> {
  const root = rootData(options);
  const handler = createStaticHandler([
    { id: "root", path: "*", element, loader: () => root },
  ]);
  const url = new URL(options.route ?? "/", "http://localhost/");
  const context = await handler.query(new Request(url));
  if (context instanceof Response) {
    throw new Error(`Unexpected SSR route response: ${context.status}`);
  }
  const router = createStaticRouter(handler.dataRoutes, context);
  return renderToString(
    <html
      lang={root.language}
      data-design-theme={root.designTheme.id}
      data-theme={root.theme}
    >
      <body>
        <I18nextProvider i18n={createI18n(root.language)}>
          <StaticRouterProvider
            context={context}
            hydrate={false}
            router={router}
          />
        </I18nextProvider>
      </body>
    </html>,
  );
}
