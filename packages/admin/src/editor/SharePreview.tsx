import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { FormattedDate, FormattedMessage, useIntl } from "react-intl";
import { primaryButtonClass, textLinkClass } from "../components/AuthLayout.tsx";
import { OneTimeLink } from "../components/OneTimeLink.tsx";
import { Problem } from "../components/Problem.tsx";
import { showToast } from "../components/Toast.tsx";
import { api, errorText } from "../lib/api.ts";

// Private preview links (PLAN.md v0.3): whoever has one sees the post or page as it is, before
// it's on the site, for a week, without signing in.

interface PreviewLink {
  id: string;
  createdAt: number;
  expiresAt: number;
  madeBy: string | null;
}

function linksKey(entryId: string) {
  return ["preview-links", entryId];
}

export function SharePreview({ entryId, base }: { entryId: string; base: string }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const headingId = useId();
  const [made, setMade] = useState<string | null>(null);
  const links = useQuery({
    queryKey: linksKey(entryId),
    queryFn: () => api<{ links: PreviewLink[] }>(`/admin/entries/${entryId}/preview-links`),
  });
  const make = useMutation({
    mutationFn: () =>
      api<{ link: PreviewLink; token: string }>(`/admin/entries/${entryId}/preview-links`, {
        method: "POST",
      }),
    onSuccess: ({ token }) => {
      setMade(`${base}/p/${token}`);
      void queryClient.invalidateQueries({ queryKey: linksKey(entryId) });
    },
  });
  const takeBack = useMutation({
    mutationFn: (id: string) => api(`/admin/preview-links/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setMade(null);
      void queryClient.invalidateQueries({ queryKey: linksKey(entryId) });
      showToast({ message: intl.formatMessage({ id: "share.takenBack" }) });
    },
    onError: (error) =>
      showToast({
        message: errorText(error, intl.formatMessage({ id: "offline.body" })),
        sticky: true,
      }),
  });
  const working = links.data?.links ?? [];

  return (
    <section aria-labelledby={headingId} className="card grid grid-cols-1 gap-3 p-4 sm:px-5">
      <h3 id={headingId} className="text-lg font-bold">
        <FormattedMessage id="share.heading" />
      </h3>
      <p className="text-muted">
        <FormattedMessage id="share.body" />
      </p>
      {made ? (
        <OneTimeLink link={made} label={intl.formatMessage({ id: "share.linkLabel" })}>
          {intl.formatMessage({ id: "share.made" })}
        </OneTimeLink>
      ) : (
        <div>
          <button
            type="button"
            aria-disabled={make.isPending}
            onClick={() => {
              if (!make.isPending) make.mutate();
            }}
            className={`${primaryButtonClass} aria-disabled:opacity-60`}
          >
            <FormattedMessage id="share.make" />
          </button>
        </div>
      )}
      {/* Always mounted: screen readers can miss a live region added along with its text. */}
      <p role="alert" className="font-medium text-danger empty:sr-only">
        {make.isError && <Problem error={make.error} />}
      </p>
      {working.length > 0 && (
        <div>
          <h4 className="font-semibold">
            <FormattedMessage id="share.working" values={{ count: working.length }} />
          </h4>
          <ul className="mt-1 grid gap-1">
            {working.map((link) => (
              <li key={link.id} className="flex flex-wrap items-center gap-x-4">
                <span className="text-sm">
                  <FormattedMessage
                    id={link.madeBy ? "share.until" : "share.untilNoName"}
                    values={{
                      name: link.madeBy,
                      date: <FormattedDate value={link.expiresAt} dateStyle="medium" />,
                    }}
                  />
                </span>
                <button
                  type="button"
                  aria-disabled={takeBack.isPending}
                  onClick={() => {
                    if (!takeBack.isPending) takeBack.mutate(link.id);
                  }}
                  className={`${textLinkClass} aria-disabled:opacity-60`}
                >
                  <FormattedMessage id="share.takeBack" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
