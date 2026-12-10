import { createContext, useContext } from "react";

export type View = "home" | "leads" | "approvals" | "calls" | "runs" | "lessons" | "settings";

export interface Nav {
  view: View;
  leadId: string | null;
  go: (view: View, leadId?: string | null) => void;
  openLead: (id: string) => void;
}

export const NavCtx = createContext<Nav>({ view: "home", leadId: null, go: () => undefined, openLead: () => undefined });
export const useNav = () => useContext(NavCtx);
