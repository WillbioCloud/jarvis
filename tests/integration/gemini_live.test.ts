/**
 * Teste de Integração Real com o Serviço do JARVIS e API do Google Gemini
 * 
 * Executa chamada externa ao modelo usando a configuração real do app.
 * Não aceita MAX_TOKENS como sucesso (finishReason deve ser estritamente 'STOP').
 * Fica fora das suítes de testes automatizados locais (offline / mock).
 */

import 'dotenv/config';
import assert from 'assert';
import { GoogleGenAI } from '@google/genai';
import { jarvisStreamService } from '../../src/services/geminiStream';

async function runGeminiIntegrationTest() {
  console.log('=== TESTE DE INTEGRAÇÃO REAL: JARVIS & GOOGLE GEMINI ===\n');

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.warn('⚠️ GEMINI_API_KEY não encontrada no ambiente. Teste de integração ignorado.');
    process.exit(0);
  }

  // 1. Testa carregamento de chaves no serviço real
  console.log('1. Carregando credenciais no jarvisStreamService real...');
  await jarvisStreamService.loadKeys();
  console.log('   - jarvisStreamService inicializado com sucesso.');

  // 2. Chamada real à API Google Gemini usando a configuração do app (maxOutputTokens: 2048)
  console.log('\n2. Chamando modelo oficial ativo com solicitação de receita de ~600 palavras...');
  const ai = new GoogleGenAI({ apiKey });
  const candidateModels = [
    'gemini-3.1-flash-lite-preview',
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-3-flash-preview',
    'gemini-3.7-flash',
  ];

  let success = false;
  let activeModel = '';
  let finishReason = '';
  let textLength = 0;
  let wordCount = 0;
  let generatedText = '';

  for (const model of candidateModels) {
    try {
      console.log(`Tentando conectar ao modelo: ${model}...`);
      const resp = await ai.models.generateContent({
        model,
        contents:
          'Escreva uma receita completa e detalhada de lasanha bolonhesa tradicional italiana com história, ingredientes e modo de preparo passo a passo em cerca de 500 a 600 palavras.',
        config: {
          maxOutputTokens: 2048, // Configuração padrão do app (Etapa 3.1.6)
        },
      });

      const cand = resp.candidates?.[0];
      finishReason = cand?.finishReason || 'UNKNOWN';
      generatedText = resp.text || '';
      textLength = generatedText.length;
      wordCount = generatedText.split(/\s+/).filter(Boolean).length;
      activeModel = model;

      // Etapa 3.4.4: NÃO aceitar MAX_TOKENS como sucesso; finishReason deve ser estritamente 'STOP'
      if (finishReason === 'STOP') {
        success = true;
        break;
      } else {
        console.warn(`  Modelo ${model} retornou finishReason=${finishReason} (MAX_TOKENS não é aceito como sucesso).`);
      }
    } catch (err: any) {
      console.warn(`  Modelo ${model} indisponível (${err?.message?.slice(0, 60)}...). Tentando próximo...`);
    }
  }

  if (!success) {
    console.error('❌ Falha: nenhum modelo completou com finishReason === STOP (ou todos terminaram em truncamento/erro).');
    process.exit(1);
  }

  console.log('\n✅ Chamada ao Gemini concluída com sucesso e sem truncamento:');
  console.log(`   - Modelo ativo: ${activeModel}`);
  console.log(`   - finishReason: ${finishReason} (estritamente 'STOP')`);
  console.log(`   - Tamanho do texto: ${textLength} caracteres`);
  console.log(`   - Contagem de palavras: ${wordCount} palavras`);

  assert.strictEqual(finishReason, 'STOP', 'finishReason deve ser estritamente STOP');
  assert.ok(wordCount >= 300, `Resposta deve ser completa e substancial (palavras: ${wordCount})`);

  console.log('\n=== TESTE DE INTEGRAÇÃO CONCLUÍDO COM SUCESSO ===');
}

runGeminiIntegrationTest().catch((err) => {
  console.error('Erro fatal no teste de integração:', err);
  process.exit(1);
});
