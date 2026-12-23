import { LanguageProvider } from "./lib/i18n/LanguageProvider";
import { RouterProvider } from "@tanstack/react-router";
import { router } from "./router";
import { persister, queryClient, revalidateRestoredQueries } from "./lib/queryClient";
import { PersistedQueryClientProvider } from "./components/PersistedQueryClientProvider";
import { OnboardingGate } from "./components/onboarding/OnboardingGate";
import { LanguageUpgradeSuggestion } from "./components/onboarding/LanguageUpgradeSuggestion";
import { RemotePairingGate } from "./components/remote/RemotePairingGate";
import { Toaster } from "./components/ui/sonner";
import { AmbientBackground } from "./components/AmbientBackground";
import { AnimationsProvider } from "./lib/animations/AnimationsProvider";
import { MonoFontProvider } from "@/lib/fonts/MonoFontProvider";
import { useLinkMenuListener } from "./components/links/useLinkMenuListener";
import { useConversationPreloadIntent } from "./hooks/useConversationPreloadIntent";
import { useKeyboardSurfacePrefetch } from "./components/lazy/keyboard-surfaces";
import { SidebarWorkspacesProvider } from "./components/SidebarWorkspacesProvider";

const PERSIST_MAX_AGE_MS = 1000 * 60 * 60 * 24; // 24h

export default function App() {
  useLinkMenuListener();
  useConversationPreloadIntent();
  useKeyboardSurfacePrefetch();
  return (
    <PersistedQueryClientProvider
      client={queryClient}
      persister={persister}
      maxAge={PERSIST_MAX_AGE_MS}
      onRestored={revalidateRestoredQueries}
    >
      <AnimationsProvider>
        <MonoFontProvider>
          <Toaster />
          <RemotePairingGate>
            <LanguageProvider>
              <SidebarWorkspacesProvider>
                <AmbientBackground />
                <OnboardingGate
                  openSettings={() => router.navigate({ to: "/settings" })}
                  languageSuggestion={<LanguageUpgradeSuggestion />}
                >
                  <RouterProvider router={router} />
                </OnboardingGate>
              </SidebarWorkspacesProvider>
            </LanguageProvider>
          </RemotePairingGate>
        </MonoFontProvider>
      </AnimationsProvider>
    </PersistedQueryClientProvider>
  );
}
