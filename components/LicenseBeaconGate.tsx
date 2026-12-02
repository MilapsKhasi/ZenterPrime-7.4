import React, { useState } from 'react';
import { Monitor, ArrowRightLeft, LogOut, AlertCircle, Loader2, ShieldAlert } from 'lucide-react';
import { useLicense } from '../context/LicenseContext';
import { performAppSignOut } from '../lib/deviceAuth';

interface LicenseBeaconGateProps {
  children: React.ReactNode;
}

/**
 * Enforces License Beacon device seat ownership under account-based licensing.
 * When a Standard (1 Windows PC) or full-capacity Professional license is already active
 * on another computer, prompts the authenticated customer to transfer the seat cleanly to this PC.
 */
export const LicenseBeaconGate: React.FC<LicenseBeaconGateProps> = ({ children }) => {
  const { beacon, plan, accountEmail, devMode, transferLicenseToThisDevice, refreshLicense } = useLicense();
  const [transferring, setTransferring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const blocked = !devMode && (beacon.status === 'transfer_required' || beacon.status === 'revoked');
  if (!blocked) {
    return <>{children}</>;
  }

  const handleTransfer = async (releaseDeviceId?: string) => {
    setTransferring(true);
    setError(null);
    const res = await transferLicenseToThisDevice(releaseDeviceId);
    if (!res.success) {
      setError(res.error || 'Could not transfer license seat to this PC.');
    } else {
      await refreshLicense();
    }
    setTransferring(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-lg w-full bg-white border border-slate-200 rounded-md shadow-sm overflow-hidden">
        <div className="px-6 py-5 bg-amber-50/70 border-b border-amber-200 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-md bg-amber-100 border border-amber-300 flex items-center justify-center text-amber-800 shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
              License Beacon — Seat Active on Another Computer
            </p>
            <h1 className="text-lg font-bold text-slate-900 mt-0.5">
              {beacon.status === 'revoked'
                ? 'License Transferred to Another PC'
                : 'Device Limit Reached for Your License'}
            </h1>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Your <span className="font-semibold capitalize">{plan}</span> license ({accountEmail || 'account'}) allows{' '}
              <span className="font-semibold">
                {beacon.maxDevices} {beacon.maxDevices === 1 ? 'Windows PC' : 'Windows PCs'}
              </span>{' '}
              at a time. You can transfer your active seat to this computer immediately.
            </p>
          </div>
        </div>

        <div className="p-6 space-y-5">
          {beacon.activeDevices.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Currently Active Device{beacon.activeDevices.length > 1 ? 's' : ''}
              </p>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-md overflow-hidden">
                {beacon.activeDevices.map((dev) => (
                  <div key={dev.id} className="px-4 py-3 flex items-center justify-between gap-3 bg-white">
                    <div className="flex items-center gap-3 min-w-0">
                      <Monitor className="w-4 h-4 text-slate-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800 truncate">{dev.deviceName}</p>
                        <p className="text-[11px] text-slate-500">
                          Last active: {new Date(dev.lastBeaconAt).toLocaleString('en-IN')}
                        </p>
                      </div>
                    </div>
                    {beacon.activeDevices.length > 1 && (
                      <button
                        type="button"
                        disabled={transferring}
                        onClick={() => handleTransfer(dev.id)}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded transition-colors shrink-0"
                      >
                        Release &amp; Use This PC
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded p-3">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              disabled={transferring}
              onClick={() => handleTransfer()}
              className="flex-1 py-2.5 px-4 bg-primary hover:bg-primary-dark disabled:opacity-50 text-white text-xs font-semibold rounded transition-colors flex items-center justify-center gap-2"
            >
              {transferring ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRightLeft className="w-4 h-4" />}
              <span>{transferring ? 'Transferring License...' : 'Transfer License to This PC'}</span>
            </button>
            <button
              type="button"
              disabled={transferring}
              onClick={() => void performAppSignOut()}
              className="py-2.5 px-4 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold rounded transition-colors flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>

          <p className="text-[11px] text-slate-500 text-center">
            Need simultaneous access across multiple Windows PCs? Upgrade to ZenterPrime Professional.
          </p>
        </div>
      </div>
    </div>
  );
};
