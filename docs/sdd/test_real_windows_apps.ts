import { launch_app } from '../../electron/tools';

async function testApps() {
  const apps = [
    'chrome',
    'edge',
    'calc',
    'notepad',
    'code',
    'explorer',
    'taskmgr',
    'spotify',
    'app_inexistente_xyz',
  ];

  console.log('=== TESTE DE LAUNCH_APP NO WINDOWS REAL ===\n');
  const results: Array<{ app: string; success: boolean; message?: string; error?: string }> = [];

  for (const app of apps) {
    const res = await launch_app(app, 'model');
    results.push({ app, success: res.success, message: res.message, error: res.error });
    console.log(`[${app}] => success=${res.success} | ${res.message || res.error}`);
  }

  console.log('\n=== RESULTADOS FINAIS ===');
  console.log(JSON.stringify(results, null, 2));
}

testApps().catch(console.error);
