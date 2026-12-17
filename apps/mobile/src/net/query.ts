import { QueryClient } from '@tanstack/react-query';
import { ApiUnavailableError } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: (attempt, error) => attempt < 2 && error instanceof ApiUnavailableError,
    },
    mutations: { retry: false },
  },
});
