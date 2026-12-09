import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "./components/AppShell";
import { ChatWorkspace } from "./pages/ChatWorkspace";
import { MemoryCenter } from "./pages/MemoryCenter";
import { CronManager } from "./pages/CronManager";
import { EvalDashboard } from "./pages/EvalDashboard";
import { ModelSettings } from "./pages/ModelSettings";
import { ThemeProvider } from "./theme";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 3000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AppShell>
            <Routes>
              <Route path="/" element={<ChatWorkspace />} />
              <Route path="/memory" element={<MemoryCenter />} />
              <Route path="/cron" element={<CronManager />} />
              <Route path="/eval" element={<EvalDashboard />} />
              <Route path="/models" element={<ModelSettings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </AppShell>
        </BrowserRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
