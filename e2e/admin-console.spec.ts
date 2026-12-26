/**
 * E2E：服务端运维管理台（真实后端 + 真实浏览器）
 *
 * 与组件测试的分工：组件测试验证「点了按钮发出正确请求」，这里验证
 * 「真实服务在跑起来的时候，界面能进去、能拿到真数据、布局不塌」——
 * 管理台是「运行期操作图形化」的落点，必须有一次真实链路证据。
 *
 * 前置：playwright 配置的 webServer 需要 ADMIN_TOKEN（见 .tmp/playwright.offload.config.ts）。
 */
import { test, expect } from '@playwright/test';
import { TEST_PASSWORD } from './helpers';

const ADMIN_TOKEN = 'e2e-admin-token-0123456789';

async function unlockOnline(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/');
  await page.waitForTimeout(2000);
  const pw = page.locator('input[type="password"]');
  if (
    await page
      .getByText('创建你的笔记空间')
      .isVisible()
      .catch(() => false)
  ) {
    await pw.first().fill(TEST_PASSWORD);
    await pw.last().fill(TEST_PASSWORD);
    await page
      .getByRole('button', { name: /创建|Create/ })
      .first()
      .click();
    await page.waitForTimeout(3000);
    const done = page.getByText(/我已保存|I saved/);
    if (await done.isVisible().catch(() => false)) await done.click();
    await page.waitForTimeout(2000);
  }
  if (
    await pw
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await pw.first().fill(TEST_PASSWORD);
    await page
      .getByRole('button', { name: /^解锁$/ })
      .first()
      .click();
    await page.waitForTimeout(3000);
  }
}

test.describe('服务端运维管理台', () => {
  test('token 门禁 → 概览真实数据 → 备份/审计页可用', async ({ page }) => {
    await unlockOnline(page);

    await page.getByLabel('服务端运维').click();
    await expect(page.getByPlaceholder('ADMIN_TOKEN')).toBeVisible();

    // 错误 token：服务端 401，界面提示重新输入（不进去）
    await page.getByPlaceholder('ADMIN_TOKEN').fill('wrong-token');
    await page.getByRole('button', { name: '进入管理台' }).click();
    await expect(page.getByText('令牌无效，请重新输入。')).toBeVisible({ timeout: 15_000 });

    // 正确 token：进入控制台
    await page.getByPlaceholder('ADMIN_TOKEN').fill(ADMIN_TOKEN);
    await page.getByRole('button', { name: '进入管理台' }).click();
    await expect(page.getByRole('tab', { name: '概览' })).toBeVisible({ timeout: 15_000 });

    // 概览：聚合卡与实时连接都来自真实服务端（版本号随部署 env，不写死）
    await expect(page.getByText('服务版本')).toBeVisible();
    await expect(page.getByText('数据库大小')).toBeVisible();
    await expect(page.getByText('实时连接')).toBeVisible();
    await expect(page.getByText('备份份数')).toBeVisible();

    // 备份页：目录与保留份数来自服务端，可立即备份
    await page.getByRole('tab', { name: '备份' }).click();
    await expect(page.getByRole('button', { name: '立即备份' })).toBeVisible();
    await expect(page.getByText(/备份目录/)).toBeVisible();

    // 审计页：至少有鉴权失败那条记录（本用例刚才用错 token 触发）
    await page.getByRole('tab', { name: '审计' }).click();
    await expect(page.getByText('admin.auth_failed').first()).toBeVisible({ timeout: 15_000 });

    // 配置页：服务端配置只读表可读，重启入口默认禁用
    await page.getByRole('tab', { name: '配置' }).click();
    await expect(page.getByText('版本政策（运行期生效）')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: '重启服务' })).toBeDisabled();

    await page.screenshot({ path: '.tmp/admin-console.png' });
  });
});
