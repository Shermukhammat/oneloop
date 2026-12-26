// The Office: opening one, its 3D view, and a team at work, as Claude Code's hooks report it.
import { test, expect, command, openApp, scan, useTheme } from '../support/test.mjs';
import { connectFolder } from '../support/office.mjs';

// Without a graphics card every pixel of the 3D view takes the processor's time.
test.use({ viewport: { width: 1100, height: 640 } });

const agents = page => page.getByRole('complementary', { name: 'Agents' });
const agent = (page, name) => agents(page).getByRole('button', { name: new RegExp(`^${name} `) });

/** Chromium draws in 3D without a graphics card. Where a browser can't, the list goes on alone. */
async function expectOffice(page, browserName) {
  const drawn = page.getByRole('application', { name: /^The office in 3D/ });
  await expect(browserName === 'chromium' ? drawn : drawn.or(page.getByRole('heading', { name: 'No 3D in this browser' }))).toBeVisible({ timeout: 30_000 });
}

test('a project opens an office, and its team works on an order', { tag: '@smoke' }, async ({ page, instance, browserName }) => {
  const { project } = instance.projects[0];
  await openApp(page, instance, 'board');
  await page.getByRole('button', { name: 'Office', exact: true }).click();
  await page.getByRole('button', { name: 'Open office', exact: true }).click();
  await page.getByRole('dialog', { name: 'Open an office' }).getByRole('button', { name: 'Open office', exact: true }).click();
  await expect(agent(page, 'Robin')).toContainText('Free');
  await expectOffice(page, browserName);

  // What the chat and its agents do shows as it happens.
  const startChat = await connectFolder(instance.api, project.id), chat = startChat();
  await chat.report('UserPromptSubmit', { prompt: '/office Make the sign-in page shorter.' });
  await expect(agent(page, 'Robin')).not.toContainText('Free');
  await chat.startAgent('page', { description: 'Alex: Shorter sign-in page', prompt: 'One field less.' });
  const by = { agent_id: 'page', agent_type: 'general-purpose' };
  await chat.report('PreToolUse', { ...by, tool_name: 'Edit', tool_use_id: 'edit', tool_input: { file_path: '/app/sign-in.tsx' } });
  await expect(agent(page, 'Alex')).toContainText('Writing sign-in.tsx');
  await chat.report('SubagentStop', { ...by, last_assistant_message: 'The page has one field less.' });
  await expect(agent(page, 'Alex')).toContainText('Free');
  await chat.report('Stop', { last_assistant_message: 'The page is shorter.\n\n#2 done.' });
  const latest = agents(page).getByRole('region', { name: 'Latest' });
  await expect(latest).toContainText('The page is shorter.');

  // An order waits until the chat takes it.
  await page.getByPlaceholder('What should the team do?').fill('Try it on a phone');
  await page.getByPlaceholder('What should the team do?').press('Enter');
  await expect(latest.getByText('Waits', { exact: true })).toBeVisible();
  expect(await chat.waitForOrder()).toContain('Try it on a phone');
  await expect(latest.getByText('Waits', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: /^Board/ }).click();
  await expect(page.getByRole('region', { name: 'Done' })).toContainText('Shorter sign-in page');
});

for (const theme of ['light', 'dark']) {
  test(`the office has no serious accessibility violations (${theme})`, async ({ page, instance, browserName }) => {
    const { project } = instance.projects[0];
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await useTheme(page, theme);
    await openApp(page, instance, 'office');
    await page.getByRole('button', { name: 'Open office', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Open an office' })).toBeVisible();
    await scan(page, 'Open an office');
    await page.keyboard.press('Escape');
    const team = { name: 'Product', agents: [{ name: 'Robin', role: 'Project manager', kind: 'lead' }, { name: 'Mina', role: 'Web developer', kind: 'frontend' }] };
    await command(instance.api, 'office.open', { projectId: project.id, teams: [team] });
    await expectOffice(page, browserName);
    await agent(page, 'Mina').click();
    await expect(agents(page).getByRole('button', { name: 'Give an order' })).toBeVisible();
    await scan(page, 'Office');
    await page.getByRole('button', { name: 'Connect Claude Code' }).click();
    await expect(page.getByRole('dialog', { name: 'Connect Claude Code' }).getByRole('textbox', { name: 'Command' })).toBeVisible();
    await scan(page, 'Connect Claude Code');
    await page.keyboard.press('Escape');
    await agents(page).getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('dialog', { name: 'Mina' })).toBeVisible();
    await scan(page, 'Agent');
  });
}
