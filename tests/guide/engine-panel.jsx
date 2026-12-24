import { createRoot } from 'react-dom/client';
import { EnginePanel } from '../../src/components/EnginePanel';

createRoot(document.getElementById('root')).render(<EnginePanel profiles={[
  {vault_id:'owner',name:'Proprietário'}, {vault_id:'family',name:'Família'}
]} />);
