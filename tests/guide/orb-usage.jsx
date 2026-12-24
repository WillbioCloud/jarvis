import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OrbBar } from '../../src/components/OrbBar';
import '../../src/index.css';

function TestBar() {
  const [active,setActive]=useState(false);
  return <div style={{width:332,marginLeft:'auto'}}>
    <OrbBar sessionActive={active} operationalState="idle"
      onToggleSession={()=>setActive(!active)} onSubmitText={()=>{}}/>
  </div>;
}
createRoot(document.getElementById('root')).render(<TestBar/>);
