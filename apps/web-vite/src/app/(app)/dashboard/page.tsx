import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, Camera } from 'lucide-react';
import { api } from '../../_lib/api';
import { ROLE_LABEL } from '../../_lib/types';
import { Loading, Notice, PageHeader, Panel, btn, btnGhost, useMe } from '../../_components/Shell';

interface Org {
  id: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  defaultCurrency: string;
  timezone: string;
}

// Home screen. Expense submission and approvals arrive in the next phases; for now it shows who you are signed in as.
export default function Home() {
  const me = useMe();
  const org = useQuery({ queryKey: ['organization'], queryFn: () => api<Org>('GET', '/corp/organization') });
  const m = me.data?.organization;
  if (org.isLoading) return <Loading />;

  return (
    <>
      <PageHeader title={`Hello, ${me.data?.user.name ?? ''}`} subtitle={m ? ROLE_LABEL[m.role] : undefined}
        action={
          <div className="flex flex-wrap gap-2">
            <Link to="/expenses/scan" className={btnGhost}>
              <Camera size={16} /> Scan receipt
            </Link>
            <Link to="/expenses/new" className={btn}>Add expense</Link>
          </div>
        }
      />
      <Notice error={org.error} />
      {org.data && (
        <Panel title="Your organisation" icon={Building2} tone="blue" className="max-w-xl">
          <dl className="grid grid-cols-3 gap-y-2 text-sm">
            <dt className="text-slate-500">Name</dt>
            <dd className="col-span-2 font-medium text-slate-800">{org.data.name}</dd>
            {org.data.legalName && (
              <>
                <dt className="text-slate-500">Legal name</dt>
                <dd className="col-span-2 text-slate-800">{org.data.legalName}</dd>
              </>
            )}
            {org.data.gstin && (
              <>
                <dt className="text-slate-500">GSTIN</dt>
                <dd className="col-span-2 font-mono text-slate-800">{org.data.gstin}</dd>
              </>
            )}
            <dt className="text-slate-500">Currency</dt>
            <dd className="col-span-2 text-slate-800">{org.data.defaultCurrency}</dd>
          </dl>
        </Panel>
      )}
      <p className="mt-6 max-w-xl text-sm text-slate-500">
        Expenses you submit are reviewed by your manager, or by the finance team when you have none.
      </p>
    </>
  );
}
