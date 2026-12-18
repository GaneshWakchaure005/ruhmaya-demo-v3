import { createContext, useContext, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';

export type IntakeReceipt = {
  serviceId: string; intakeId: string; receiptToken?: string; status: 'accepted';
};

type Receipts = {
  accept: (receipt: IntakeReceipt) => void;
  get: (serviceId: string) => IntakeReceipt | undefined;
  clear: (serviceId?: string) => void;
};

const ReceiptContext = createContext<Receipts | null>(null);

export function IntakeReceiptProvider({ children }: { children: ReactNode }) {
  const receipts = useRef(new Map<string, IntakeReceipt>());
  const store = useMemo<Receipts>(() => ({
    accept: receipt => { receipts.current.set(receipt.serviceId, receipt); },
    get: serviceId => receipts.current.get(serviceId),
    clear: serviceId => { if (serviceId) receipts.current.delete(serviceId); else receipts.current.clear(); }
  }), []);
  return <ReceiptContext.Provider value={store}>{children}</ReceiptContext.Provider>;
}

export function useIntakeReceipts() {
  const receipts = useContext(ReceiptContext);
  if (!receipts) throw new Error('Intake receipts require the RUHMAYA shell.');
  return receipts;
}
