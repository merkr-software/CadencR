import type { Guide } from "../guide-types";

/** Beyond this computer: other machines, and the phone. */

export const machines: Guide = {
  id: "machines",
  introducedIn: "0.18.0",
  group: "devices",
  place: "machines",
  copy: (t) => ({
    title: t("guides.machines.title", "Several machines, one app"),
    description: t(
      "guides.machines.description",
      "Pair another computer, then start and follow its agents from here.",
    ),
  }),
  steps: [
    {
      anchor: "machines.paired",
      illustration: "machines-pair",
      copy: (t) => ({
        title: t("guides.machines.pair.title", "Pair another computer"),
        body: t(
          "guides.machines.pair.body",
          "Install CadencR there too, then link the two with a code. Its conversations join yours in the sidebar.",
        ),
      }),
    },
    {
      anchor: "machines.paired",
      illustration: "machines-run",
      copy: (t) => ({
        title: t("guides.machines.run.title", "Start an agent over there"),
        body: t(
          "guides.machines.run.body",
          "A new conversation then lets you choose which machine it runs on. You follow and answer it from here, like the others.",
        ),
      }),
    },
  ],
};

export const phone: Guide = {
  id: "phone",
  introducedIn: "0.4.0",
  group: "devices",
  place: "devices",
  copy: (t) => ({
    title: t("guides.phone.title", "Your agents on your phone"),
    description: t(
      "guides.phone.description",
      "Answer and start agents away from your computer, while they keep working on it.",
    ),
  }),
  steps: [
    {
      anchor: "machines.devices",
      illustration: "phone-follow",
      copy: (t) => ({
        title: t("guides.phone.pair.title", "Take your agents with you"),
        body: t(
          "guides.phone.pair.body",
          "Turn on remote access and scan the code with your phone. The agents stay on this computer; you answer them from anywhere it can be reached.",
        ),
      }),
    },
  ],
};
