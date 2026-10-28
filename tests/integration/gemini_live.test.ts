/**
 * Teste de Integração Real com a API do Google Gemini
 * 
 * Executa chamada externa ao modelo usando a configuração real do app.
 * Fica fora das suítes de testes automatizados locais (offline / mock).
 */

import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { jarvisStreamService } from '../../src/services/geminiStream';

async function runGeminiIntegrationTest() {
  console.log('=== TESTE DE INTEGRAÇÃO REAL: GOOGLE GEMINI ===\n');

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.warn('⚠️ GEMINI_API_KEY não encontrada no ambiente. Teste de integração ignorado.');
    process.exit(0);
  }

  const ai = new GoogleGenAI({ apiKey });
  const models = [
    'gemini-3.8-flash',
    'gemini-3-flash-preview',
    'gemini-3.5-flash',
    'gemini-3.7-flash',
    'gemini-3.1-flash-lite-preview',
  ];

  let success = false;
  let activeModel = '';
  let finishReason = '';
  let textLength = 0;
  let wordCount = 0;

  for (const model of models) {
    try {
      console.log(`Tentando conectar ao modelo: ${model}...`);
      const resp = await ai.models.generateContent({
        model,
        contents:
          'Escreva uma receita completa e detalhada de lasanha bolonhesa tradicional italiana com história, ingredientes e modo de preparo passo a passo em cerca de 600 palavras.',
        config: {
          maxOutputTokens: 2048, // Configuração padrão do app
        },
      });

      const cand = resp.candidates?.[0];
      finishReason = cand?.finishReason || 'UNKNOWN';
      textLength = resp.text?.length || 0;
      wordCount = resp.text?.split(/\s+/).length || 0;
      activeModel = model;
      success = true;
      break;
    } catch (err: any) {
      console.warn(`  Modelo ${model} indisponível temporariamente (${err?.message?.slice(0, 60)}...). Tentando próximo...`);
    }
  }

  if (!success) {
    console.error('❌ Falha ao obter resposta de todos os modelos candidatos na cascata.');
    process.exit(1);
  }

  console.log('\n✅ Chamada ao Gemini concluída com sucesso:');
  console.log(`   - Modelo ativo: ${activeModel}`);
  console.log(`   - finishReason: ${finishReason}`);
  console.log(`   - Tamanho do texto: ${textLength} caracteres`);
  console.log(`   - Contagem de palavras: ${wordCount}`);

  if (finishReason !== 'STOP' && finishReason !== 'MAX_TOKENS') {
    console.error(`❌ finishReason inesperado: ${finishReason}`);
    process.exit(1);
  }

  console.log('\n=== TESTE DE INTEGRAÇÃO CONCLUÍDO COM SUCESSO ===');
}

runGeminiIntegrationTest().catch((err) => {
  console.error('Erro fatal no teste de integração:', err);
  process.exit(1);
});
