import { describe, it } from 'node:test';
import assert from 'node:assert';
import { jarvisStreamService } from '../../src/services/geminiStream.js';
import { toolRegistry } from '../../src/services/toolRegistry.js';

describe('ImagePanel and Side Panels Closing & Intents', () => {
  it('detects local intent to close image panel', async () => {
    const inputs = [
      'feche as fotos',
      'fechar imagens',
      'feche as imagens',
      'feche o painel de fotos',
      'fechar galeria',
      'oculte as fotos',
    ];

    for (const input of inputs) {
      const intent = await jarvisStreamService.detectLocalToolIntent(input);
      assert.ok(intent, `Deveria detectar intenção para "${input}"`);
      assert.strictEqual(intent.toolName, 'close_image_panel', `Intenção para "${input}" deveria ser close_image_panel`);
    }
  });

  it('detects local intent to close notes panel and reminders panel', async () => {
    const closeNotes = await jarvisStreamService.detectLocalToolIntent('feche as notas');
    assert.ok(closeNotes);
    assert.strictEqual(closeNotes.toolName, 'close_notes_panel');

    const closeReminders = await jarvisStreamService.detectLocalToolIntent('feche a agenda');
    assert.ok(closeReminders);
    assert.strictEqual(closeReminders.toolName, 'close_reminders_panel');
  });

  it('executes close_image_panel tool in ToolRegistry and triggers electronAPI and customEvent', async () => {
    let closedImagePanelCalled = false;
    let customEventDispatched: string | null = null;

    const mockCtx = {
      electronAPI: {
        closeImagePanel: async () => {
          closedImagePanelCalled = true;
          return { success: true };
        },
      },
      dispatchCustomEvent: (eventName: string) => {
        customEventDispatched = eventName;
      },
    } as any;

    const outcome = await toolRegistry.execute('close_image_panel', {}, mockCtx);
    assert.strictEqual(outcome.ok, true);
    assert.strictEqual(closedImagePanelCalled, true);
    assert.strictEqual(customEventDispatched, 'jarvis:close-image-panel');
  });

  it('executes close_notes_panel and close_reminders_panel in ToolRegistry', async () => {
    let closedNotes = false;
    let closedReminders = false;

    const mockCtx = {
      electronAPI: {
        closeNotesPanel: async () => {
          closedNotes = true;
          return { success: true };
        },
        closeRemindersPanel: async () => {
          closedReminders = true;
          return { success: true };
        },
      },
    } as any;

    const outNotes = await toolRegistry.execute('close_notes_panel', {}, mockCtx);
    assert.strictEqual(outNotes.ok, true);
    assert.strictEqual(closedNotes, true);

    const outReminders = await toolRegistry.execute('close_reminders_panel', {}, mockCtx);
    assert.strictEqual(outReminders.ok, true);
    assert.strictEqual(closedReminders, true);
  });
});
