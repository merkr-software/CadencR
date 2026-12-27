import { useState } from "react";
import type { MeshNode } from "@/api/generated";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useUiTranslation } from "@/lib/i18n/ui";
import { JoinMachineForm } from "./JoinMachineForm";
import type { MintedCode } from "./share-code";
import { ShareMachineCode } from "./ShareMachineCode";

type Direction = "share" | "join";

function isDirection(value: string): value is Direction {
  return value === "share" || value === "join";
}

/**
 * Pair a machine, in either direction: make a code here for the other
 * machine to paste ("Add this machine to another"), or paste the other
 * machine's code here ("Join a machine"). Either way both machines end up
 * paired with each other.
 */
export function AddMachineDialog({
  minted,
  onMinted,
  onPaired,
  onOpenChange,
}: {
  /** The code made here last, kept by the caller across openings. */
  minted: MintedCode | null;
  onMinted: (minted: MintedCode) => void;
  onPaired: (node: MeshNode) => void;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const [direction, setDirection] = useState<Direction>("share");
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="grid-rows-[auto_minmax(0,1fr)] sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("settings.machines.add.title", "Add a machine")}</DialogTitle>
          <DialogDescription>
            {t(
              "settings.machines.add.subtitle",
              "Pair this machine with another computer or a cadencr serve server. One code, used on either side, pairs both.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Tabs
            value={direction}
            onValueChange={(value) => {
              if (isDirection(value)) setDirection(value);
            }}
          >
            <TabsList>
              <TabsTrigger value="share">
                {t("settings.machines.add.share.tab", "Add this machine to another")}
              </TabsTrigger>
              <TabsTrigger value="join">
                {t("settings.machines.add.join.tab", "Join a machine")}
              </TabsTrigger>
            </TabsList>
            {/* Both kept mounted: switching tabs must not make (and so invalidate)
                another code, nor drop a pairing on its way. */}
            <TabsContent value="share" forceMount className="pt-5 data-[state=inactive]:hidden">
              <ShareMachineCode minted={minted} onMinted={onMinted} />
            </TabsContent>
            <TabsContent value="join" forceMount className="pt-5 data-[state=inactive]:hidden">
              <JoinMachineForm onDone={() => onOpenChange(false)} onPaired={onPaired} />
            </TabsContent>
          </Tabs>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
