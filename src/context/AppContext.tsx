/**
 * Baraka Market — legacy context façade (P0 context split).
 * The monolithic provider is now three memoized domains:
 *   SessionContext (outer: session, prefs, update badge, guards),
 *   AdminContext   (middle: catalog/admin data + CRUD, consumes session),
 *   SaleContext    (inner: sale flow + commits, consumes session + admin).
 * AppProvider composes them in that order; useApp() merges the three
 * memoized values so the existing consumers keep working untouched
 * (hot paths migrate to useSession/useAdmin/useSale selectively).
 * No state lives here anymore — this file is composition + compat only.
 */
import React, { createContext, useContext, useMemo } from 'react';
import { SessionProvider, useSession, type SessionContextType } from './SessionContext';
import { AdminProvider, useAdmin, type AdminContextType } from './AdminContext';
import { SaleProvider, useSale, type SaleContextType } from './SaleContext';

export type AppContextType = SessionContextType & AdminContextType & SaleContextType;

const AppContext = createContext<AppContextType | null>(null);

function MergedProvider({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const admin = useAdmin();
  const sale = useSale();
  const value = useMemo<AppContextType>(
    () => ({ ...session, ...admin, ...sale }),
    [session, admin, sale],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <SessionProvider>
      <AdminProvider>
        <SaleProvider>
          <MergedProvider>{children}</MergedProvider>
        </SaleProvider>
      </AdminProvider>
    </SessionProvider>
  );
};

export const useApp = (): AppContextType => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
