/**
 * @file Plugins' short-lived lines just above the prompt (voice's captions): drawn when the TUI redraws, which
 * a plugin asks for through its live host.
 * @see {@link ../../../../docs/architecture/plugins.md#live-plugins | Plugins: live plugins}
 */
import { Box, Text } from 'ink';
import type { Session } from '../session.ts';

export function PluginOverlay({ session }: { session: Session }) {
  const lines = session.plugins.flatMap((p) => p.session.overlay?.() ?? []);
  if (lines.length === 0) return null;
  return (
    <Box flexDirection="column" paddingLeft={2} marginTop={1}>
      {lines.map((line, i) => (
        // Older lines dimmed, the newest in full. The same words can come twice, so the place is in the key.
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are replaced whole, never reordered
        <Text key={`${i}:${line}`} color={i === lines.length - 1 ? 'white' : 'gray'} wrap="truncate-end">
          {line}
        </Text>
      ))}
    </Box>
  );
}
