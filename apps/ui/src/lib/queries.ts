// Server state as react-query hooks, and actions that report failures as
// toasts.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api.ts';
import { useToast } from './toast.tsx';

export const useWorkspace = () => useQuery({ queryKey: ['workspace'], queryFn: api.workspace });
export const useEnvState = () => useQuery({ queryKey: ['env'], queryFn: api.env });
export const useSessions = () => useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
export const useRun = (id: string) => useQuery({ queryKey: ['run', id], queryFn: () => api.run(id) });
export const useCheckRuns = () => useQuery({ queryKey: ['checkRuns'], queryFn: api.checkRuns });
export const useCheckRun = (id: string) => useQuery({ queryKey: ['checkRun', id], queryFn: () => api.checkRun(id) });
/** The runs one test run made (kept up to date by the run events). */
export const useCheckRunRuns = (id: string) => useQuery({ queryKey: ['checkRunRuns', id], queryFn: () => api.checkRunRuns(id) });
/** Checked now and then, and when the window gets focus: an update makes the app offer a restart. */
export const useAppInfo = () => useQuery({ queryKey: ['app'], queryFn: api.app, refetchInterval: 30_000, refetchOnWindowFocus: true });
export const useSecrets = () => useQuery({ queryKey: ['secrets'], queryFn: api.secrets });
export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: api.accounts });

/** A mutation that reports failures as a toast. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>, opts: { success?: string } = {}) {
  const toast = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: A) => fn(...args),
    onError: (err) => toast.error((err as Error).message),
    onSuccess: () => {
      if (opts.success) toast.success(opts.success);
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}
