import { createContext, useContext, type ReactNode } from "react";
import { CustomTabConsentDialog } from "@/components/settings/custom-tabs/CustomTabConsentDialog";
import {
  useCustomTabEnablement,
  type CustomTabEnablement,
} from "@/components/settings/custom-tabs/useCustomTabEnablement";

const EnablementContext = createContext<CustomTabEnablement | null>(null);

/**
 * The switch and the consent of every tab and page in the marketplace, above
 * its list and detail routes: a page asks for its consent once it is in,
 * wherever in the marketplace the user has gone meanwhile, and one question is
 * open at a time.
 */
export function MarketplaceEnablementProvider({
  children,
}: {
  children: ReactNode;
}): React.JSX.Element {
  const enablement = useCustomTabEnablement();
  return (
    <EnablementContext.Provider value={enablement}>
      {children}
      <CustomTabConsentDialog
        request={enablement.request}
        accepting={enablement.accepting}
        onAccept={enablement.accept}
        onCancel={enablement.cancel}
      />
    </EnablementContext.Provider>
  );
}

export function useMarketplaceEnablement(): CustomTabEnablement {
  const enablement = useContext(EnablementContext);
  if (!enablement)
    throw new Error("useMarketplaceEnablement must be used inside <MarketplaceProvider>");
  return enablement;
}
