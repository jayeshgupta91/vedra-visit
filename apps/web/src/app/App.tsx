/**
 * @file app/App.tsx
 * @module web/app
 *
 * The application root: providers + the data router. The router and query client are created
 * once, outside React state, so a re-render never resets navigation.
 */
import { RouterProvider } from 'react-router/dom';
import { createQueryClient } from '@/api/queryClient';
import { createAppRouter } from './routes';
import { Providers } from './Providers';

const queryClient = createQueryClient();
const router = createAppRouter();

/** The Entry Gate app. */
export function App() {
  return (
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>
  );
}
