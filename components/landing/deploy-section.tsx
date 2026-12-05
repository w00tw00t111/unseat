// The two ways to run Unseat, beside the setup page both of them end on.
// The section sits on the accent colour, and its inset panel opens once as
// it scrolls into view (iris-reveal.tsx): the one moment on the page,
// placed where the visitor decides to install. The accent frame and the
// panel are drawn by CSS (.iris-panel::before and ::after), so the section's
// one child is the page's usual container.

import { AppWindow } from "./app-window";
import { IrisSection } from "./iris-reveal";
import { LINKS } from "./links";
import { SCREEN, SectionHead, WRAP } from "./section-head";
import { Shot } from "./shot";

export function DeploySection() {
  return (
    <IrisSection id="deploy" aria-labelledby="deploy-title" className={`iris-panel relative ${SCREEN}`}>
      <div className={`iris-content relative z-[1] ${WRAP} grid gap-12 py-24 lg:grid-cols-2 lg:items-start lg:gap-x-6`}>
        <div className="lg:pr-12">
          <SectionHead id="deploy-title" title="Two ways to run Unseat">
            Same code and the same Postgres schema. Settings live in the database, so one image serves any install.
          </SectionHead>

          <div className="mt-10 space-y-8">
            <div>
              <h3 className="text-xl">Deploys to Vercel in one click</h3>
              <p className="mt-2 leading-relaxed text-muted-foreground">
                The button connects Neon Postgres, Vercel Blob and Resend, with no environment variables to type. Hobby is for personal use;
                a company needs Pro.
              </p>
            </div>
            <div>
              <h3 className="text-xl">Runs anywhere Docker runs</h3>
              <pre className="mono mt-3 overflow-x-auto rounded-lg bg-[#0b0c0e] px-4 py-3.5 text-sm leading-relaxed text-[#eef0f3] dark:bg-[#17181a] dark:ring-1 dark:ring-border">
                <code>
                  <span className="text-[#a3a6ab]">$ </span>docker compose up
                </code>
              </pre>
              <p className="mt-3 leading-relaxed text-muted-foreground">
                Then open localhost:3000. An Azure Container Apps template is planned.{" "}
                <a href={LINKS.dockerSteps} target="_blank" rel="noopener" className="landing-link font-medium text-foreground">
                  Read the Docker steps
                </a>
              </p>
            </div>
          </div>
        </div>

        <AppWindow>
          <Shot
            name="setup"
            width={712}
            height={540}
            sizes="(min-width: 1200px) 650px, 100vw"
            alt="Unseat's first-run setup page, listing connected services: the database and outbound email are ready, inbound email is not set yet, file storage is ready."
          />
        </AppWindow>
      </div>
    </IrisSection>
  );
}
