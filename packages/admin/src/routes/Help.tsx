import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Link } from "wouter";
import { AdminLayout, SignedIn } from "../components/AdminLayout.tsx";
import { textLinkClass } from "../components/AuthLayout.tsx";
import { Disclosure } from "../components/Disclosure.tsx";
import { OutLink } from "../components/OutLink.tsx";
import { guide } from "../lib/docs.ts";
import type { Me } from "../lib/queries.ts";

interface Topic {
  id: string;
  roles?: string[];
  /** The screen it's about. */
  href?: string;
  link?: string;
}

const TOPICS: Topic[] = [
  { id: "write", href: "/posts", link: "nav.posts" },
  { id: "change", roles: ["admin", "editor"], href: "/pages", link: "nav.pages" },
  { id: "pictures", href: "/media", link: "nav.media" },
  { id: "undo" },
  { id: "menu", roles: ["admin", "editor"], href: "/menu", link: "nav.menu" },
  { id: "look", roles: ["admin"], href: "/design", link: "nav.design" },
  { id: "people", roles: ["admin"], href: "/people", link: "nav.people" },
  { id: "backup", roles: ["admin"], href: "/settings/backups", link: "settings.backups" },
  { id: "online", roles: ["admin"], href: "/online", link: "steps.online" },
  { id: "health", roles: ["admin"], href: "/settings/health", link: "settings.health" },
  { id: "locked", href: "/account", link: "nav.account" },
];

function Answer({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <Disclosure summary={summary}>
      <div className="grid justify-items-start gap-2">{children}</div>
    </Disclosure>
  );
}

function HelpScreen({ me }: { me: Me }) {
  const isAdmin = me.user.role === "admin";
  return (
    <AdminLayout me={me} screen="help" intro={<FormattedMessage id="help.intro" />}>
      <div className="mt-6 grid gap-3">
        {TOPICS.filter((topic) => !topic.roles || topic.roles.includes(me.user.role)).map(
          (topic) => (
            <Answer key={topic.id} summary={<FormattedMessage id={`help.${topic.id}`} />}>
              <p>
                <FormattedMessage id={`help.${topic.id}Body`} />
              </p>
              {topic.href && topic.link && (
                <Link href={topic.href} className={textLinkClass}>
                  <FormattedMessage
                    id="help.goTo"
                    values={{ place: <FormattedMessage id={topic.link} /> }}
                  />
                </Link>
              )}
            </Answer>
          ),
        )}
      </div>
      <p className="mt-6 flex flex-wrap gap-x-6">
        <OutLink href={guide("")}>
          <FormattedMessage id="help.guide" />
        </OutLink>
      </p>
      {!isAdmin && (
        <p className="mt-4 text-muted">
          <FormattedMessage id="help.askAdmin" />
        </p>
      )}
    </AdminLayout>
  );
}

/** In the same place on every screen: short answers, and where to find out more. */
export function Help() {
  return <SignedIn>{(me) => <HelpScreen me={me} />}</SignedIn>;
}
