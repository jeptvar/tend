import { FormattedMessage } from "react-intl";
import { deviceRefusal } from "../lib/passkeys.ts";
import { Problem } from "./Problem.tsx";

const SAID = {
  add: {
    cancelled: "passkeys.add.cancelled",
    already: "passkeys.add.already",
    failed: "passkeys.add.failed",
  },
  use: {
    cancelled: "passkeys.use.cancelled",
    already: "passkeys.use.failed",
    failed: "passkeys.use.failed",
  },
} as const;

/** What went wrong with a passkey: what the device said, in words, or what Tend did. */
export function PasskeyProblem({ error, doing }: { error: unknown; doing: "add" | "use" }) {
  const refusal = deviceRefusal(error);
  return refusal ? <FormattedMessage id={SAID[doing][refusal]} /> : <Problem error={error} />;
}
