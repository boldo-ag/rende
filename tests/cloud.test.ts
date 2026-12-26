/**
 * A MÁQUINA NA NUVEM, sem banco (marco 11): o catálogo das placas, o script que monta a VM, o comando de
 * início e o cliente da API da Massed (com um `fetch` de mentira).
 */
import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { cloudCatalog, findOffer, formatUsd, pickProduct, productLabel, suggestCloudName, vmCostCents, type CloudInventory } from '@/lib/cloud/catalog';
import { cloudsFromEnv } from '@/lib/cloud/env';
import { massed, massedFromEnv, MASSED_API } from '@/lib/cloud/massed';
import { CloudProviderError, instanceNameFor, pickCloud } from '@/lib/cloud/provider';
import { launchScript, pickOs, shadeform, SHADEFORM_API } from '@/lib/cloud/shadeform';
import { cloudBootCommand, cloudSetupScript, MAXON_LICENSE, shellQuote } from '@/lib/cloud/setup-script';
import { startOfToday } from '@/lib/timezone';

const INVENTORY: CloudInventory = {
  gpu_1x_6000_ada: { cents: 79, available: 23 },
  gpu_2x_6000_ada: { cents: 158, available: 9 },
  gpu_4x_6000_ada: { cents: 316, available: 2 },
  gpu_8x_6000_ada: { cents: 632, available: 0 },
  gpu_4x_h100: { cents: 1092, available: 0 },
  gpu_1x_a6000_spot: { cents: 50, available: 2 },
};

describe('the GPU catalog', () => {
  it('offers the render GPUs in 1, 2, 4 and 8, with the price and the stock of now', () => {
    const models = cloudCatalog(INVENTORY);
    expect(models.map((model) => model.label)).toEqual(['RTX 6000 Ada', 'L40S', 'L40', 'RTX 5090', 'RTX 4090', 'RTX PRO 4500', 'RTX PRO 6000', 'RTX A6000']);
    expect(models[0]?.sizes).toEqual([
      { gpus: 1, product: 'gpu_1x_6000_ada', cents: 79, available: 23 },
      { gpus: 2, product: 'gpu_2x_6000_ada', cents: 158, available: 9 },
      { gpus: 4, product: 'gpu_4x_6000_ada', cents: 316, available: 2 },
      { gpus: 8, product: 'gpu_8x_6000_ada', cents: 632, available: 0 },
    ]);
    // O que a Massed não vende: sem preço e sem estoque.
    expect(models[1]?.sizes[0]).toEqual({ gpus: 1, product: 'gpu_1x_l40s', cents: null, available: 0 });
  });

  it('only accepts what the screen offers (no H100, no spot)', () => {
    expect(findOffer(INVENTORY, 'gpu_4x_6000_ada')).toEqual({ product: 'gpu_4x_6000_ada', label: '4× RTX 6000 Ada', gpus: 4, cents: 316, available: 2 });
    expect(findOffer(INVENTORY, 'gpu_4x_h100')).toBeNull();
    expect(findOffer(INVENTORY, 'gpu_1x_a6000_spot')).toBeNull();
    expect(findOffer(INVENTORY, 'gpu_2x_l40s')).toEqual({ product: 'gpu_2x_l40s', label: '2× L40S', gpus: 2, cents: 0, available: 0 });
  });

  it('keeps the GPU of last time, or picks the closest one Massed has (Turn on)', () => {
    const models = cloudCatalog({ ...INVENTORY, gpu_4x_l40s: { cents: 388, available: 3 } });
    expect(pickProduct(models, 'gpu_4x_6000_ada')).toBe('gpu_4x_6000_ada');
    // Sem 8× RTX 6000 Ada: a mesma placa, a quantidade mais perto.
    expect(pickProduct(models, 'gpu_8x_6000_ada')).toBe('gpu_4x_6000_ada');
    // Sem nenhuma RTX 6000 Ada: a próxima da lista com a quantidade mais perto.
    const noAda = cloudCatalog({ gpu_4x_l40s: { cents: 388, available: 3 }, gpu_1x_l40s: { cents: 97, available: 9 } });
    expect(pickProduct(noAda, 'gpu_4x_6000_ada')).toBe('gpu_4x_l40s');
    // Empate: a menor (de 4, entre 2 e 8... aqui só 1 e 8: o 1 está mais perto).
    expect(pickProduct(cloudCatalog({ gpu_1x_6000_ada: { cents: 79, available: 1 }, gpu_8x_6000_ada: { cents: 632, available: 1 } }), 'gpu_4x_6000_ada')).toBe('gpu_1x_6000_ada');
    expect(pickProduct(cloudCatalog({ gpu_2x_6000_ada: { cents: 158, available: 1 }, gpu_8x_6000_ada: { cents: 632, available: 1 } }), 'gpu_4x_6000_ada')).toBe('gpu_2x_6000_ada');
    expect(pickProduct(cloudCatalog({}), 'gpu_4x_6000_ada')).toBeNull();
    expect(pickProduct(models, null)).toBe('gpu_4x_6000_ada');
    expect([productLabel('gpu_4x_l40s'), productLabel('gpu_4x_h100')]).toEqual(['4× L40S', null]);
  });

  it('suggests the first free name, and counts the cost by the hour', () => {
    expect(suggestCloudName(new Set())).toBe('CLOUD-01');
    expect(suggestCloudName(new Set(['CLOUD-01', 'CLOUD-02']))).toBe('CLOUD-03');
    expect(formatUsd(316)).toBe('US$ 3.16');
    const start = new Date('2026-10-16T10:00:00Z');
    expect(vmCostCents({ centsPerHour: 316, createdAt: start, terminatedAt: null }, new Date('2026-10-16T12:30:00Z'))).toBe(790);
    expect(vmCostCents({ centsPerHour: 316, createdAt: start, terminatedAt: new Date('2026-10-16T11:00:00Z') }, new Date('2026-10-17T00:00:00Z'))).toBe(316);
  });

  it('the day starts at midnight in São Paulo', () => {
    expect(startOfToday(new Date('2026-10-16T20:00:00Z')).toISOString()).toBe('2026-10-16T03:00:00.000Z');
    expect(startOfToday(new Date('2026-10-17T02:00:00Z')).toISOString()).toBe('2026-10-16T03:00:00.000Z');
  });
});

describe('the setup script of the VM', () => {
  const script = cloudSetupScript({ server: 'https://render.example.com', token: 'rende_m_abc', maxon: { email: 'maxon@example.com', password: "pa'ss {{TOKEN}} $x" }, installs: [] });

  it('carries the values quoted for bash, filled in one pass', () => {
    expect(script).toContain("SERVER='https://render.example.com'");
    expect(script).toContain("TOKEN='rende_m_abc'");
    expect(script).toContain(`MAXON_PASSWORD='pa'\\''ss {{TOKEN}} $x'`);
    expect(script).toContain(`LICENSE='${MAXON_LICENSE}'`);
    expect(script).not.toMatch(/\{\{(SERVER|MAXON_EMAIL|LICENSE)\}\}/u);
  });

  it('deletes itself first, tells each step, and gives the license back when it fails', () => {
    const lines = script.split('\n');
    expect(lines[0]).toBe('#!/bin/bash');
    expect(lines.find((line) => !line.startsWith('#') && line.trim() !== '')).toBe('rm -f "$0"');
    for (const step of ['installing', 'licensing', 'starting']) expect(script).toContain(`step ${step} ""`);
    expect(script).toContain('fail "No free Maxon license"');
    expect(script).toMatch(/fail\(\) \{[\s\S]*mx1 license release "\$LICENSE"/u);
    expect(script).toContain('RestartPreventExitStatus=76');
    expect(script).toContain('Environment=RENDE_RENDER_LANES=$LANES');
    // Os nomes de cada Ubuntu (o 24.04 da 8× RTX 5090, 29/10/2026), e o C4D que não abre para antes do primeiro job.
    expect(script).toContain('RELEASE_LIBS="libsoup-2.4-1 libwebkit2gtk-4.0-37" ;;');
    // No 24.04, o WebKit 4.0 vem do 22.04, com prioridade baixa (só o que falta).
    expect(script).toContain("'deb http://archive.ubuntu.com/ubuntu jammy main universe'");
    expect(script).toContain("'Pin: release n=jammy' 'Pin-Priority: 100'");
    expect(script).toContain('*) RELEASE_LIBS="libsoup2.4-1 libwebkit2gtk-4.0-37" ;;');
    expect(script).toContain('fail "Cinema 4D is missing libraries on Ubuntu $VERSION_ID: $MISSING"');
    expect(script.indexOf('Cinema 4D is missing libraries')).toBeLessThan(script.indexOf('step licensing'));
    // O Redshift também (29/10/2026, o C4D instalado num Ubuntu 24.04 limpo): libgomp e libtbb.
    expect(script).toContain('vulkan-tools libgomp1 libtbb12');
    expect(script).toContain("find \"$C4D_DIR\" \"$RS_DIR/bin\" -name 'libredshift-core*.so'");
    // O Redshift das torres (13/11/2026): baixa junto com o C4D, troca o plugin que veio com ele e o agente sabe a versão.
    expect(script).toContain("RS_RUN='redshift_2026.9.0_2810739899_linux_x64.run'");
    expect(script).toContain('wget -q "https://installer.maxon.net/installer/rs/$RS_RUN" -O /workspace/redshift.run &');
    expect(script.indexOf('redshift.run &')).toBeLessThan(script.indexOf('Cinema4D_2026_2026.4_Linux.sh --accept'));
    expect(script).toContain('sudo cp -R "$RS_DIR/redshift4c4d/R2026/Redshift" "$C4D_DIR/bin/plugins/Redshift"');
    expect(script).toContain('fail "Redshift $RS_VERSION did not install"');
    expect(script).toContain('RS_ENV="Environment=RENDE_REDSHIFT_VERSION=$RS_VERSION REDSHIFT_COREDATAPATH=$RS_DIR"');
    // E os módulos que gravam a imagem (no 24.04 faltava o WebKit 4.0 neles: o C4D abria e nenhum frame saía).
    expect(script).toContain('"$C4D_DIR/bin/corelibs/image.module.xso64" "$C4D_DIR/bin/corelibs/c4d_base.xso64"');
  });

  it('without Cinema 4D (etapa 6): only the recipe installs, no Maxon login in the script, and no quotes from a recipe leak out', () => {
    const blender = cloudSetupScript({
      server: 'https://render.example.com',
      token: 'rende_m_abc',
      maxon: null,
      installs: [{ name: 'Blender "5" + Cycles', script: "set -e\necho 'it is {{TOKEN}}'", programs: ['/opt/blender/blender', 'blender'] }],
    });
    expect(blender).toContain('WITH_C4D=0');
    expect(blender).toContain("MAXON_EMAIL=''");
    expect(blender).toContain("install_renderer 'Blender 5 + Cycles' 'set -e\necho '\\''it is {{TOKEN}}'\\''' '/opt/blender/blender' 'blender'");
    expect(spawnSync('bash', ['-n'], { input: blender, encoding: 'utf8' }).stderr).toBe('');
    expect(script).toContain('WITH_C4D=1');
    expect(script).not.toMatch(/^install_renderer /mu);
  });

  it('runs the install of a recipe, and fails when it fails or leaves no program', () => {
    // A função de verdade do script, com o sudo, o timeout e os avisos trocados.
    const body = /install_renderer\(\) \{[\s\S]*?\n\}/u.exec(script)?.[0] ?? '';
    const run = (call: string) => spawnSync('bash', ['-c', `sudo() { shift; "$@"; }; timeout() { shift; "$@"; }; say() { echo "say $*"; }; step() { echo "step $*"; }; fail() { echo "FAIL $1"; exit 1; }\n${body}\n${call}`], { encoding: 'utf8' });
    const ok = run("install_renderer 'Fake' 'echo hi from the install' /nowhere/fake sh");
    expect([ok.status, ok.stdout]).toEqual([0, 'say installing Fake\nstep installing Fake\nhi from the install\nsay Fake is at sh\n']);
    expect(run("install_renderer 'Fake' 'exit 3' sh").stdout).toContain('FAIL the install of Fake failed');
    expect(run("install_renderer 'Fake' 'true' /nowhere/fake").stdout).toContain('FAIL Fake did not install');
  });

  it('is valid bash (bash -n), and so is the boot command', () => {
    expect(spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' }).stderr).toBe('');
    expect(spawnSync('bash', ['-n'], { input: cloudBootCommand('https://render.example.com', 'A'.repeat(43)), encoding: 'utf8' }).stderr).toBe('');
  });

  it('quotes for bash', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });

  it('the boot command only has the address and the one-time code', () => {
    const code = 'A'.repeat(43);
    const command = cloudBootCommand('https://render.example.com', code);
    expect(command).toContain(`https://render.example.com/install/cloud/${code}`);
    expect(command).toContain('/dev/shm/rende-setup.sh');
    // Num serviço só dele (a Shadeform mata o que sobra do comando de início), com o setsid de reserva.
    expect(command).toContain('sudo systemd-run --unit=rende-setup --collect');
    expect(command).toContain('|| (setsid bash /dev/shm/rende-setup.sh');
    expect(command).not.toContain('rende_m_');
    expect(() => cloudBootCommand('https://render.example.com/x; rm -rf /', code)).toThrow();
    expect(() => cloudBootCommand('https://render.example.com', "x'; reboot")).toThrow();
  });
});

describe('the Massed API client', () => {
  function fakeFetch(answers: Record<string, { status: number; body: unknown }>) {
    const calls: Array<{ url: string; method: string; body: unknown; auth: string | null }> = [];
    const fn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body === undefined ? null : JSON.parse(String(init.body)), auth: new Headers(init?.headers).get('authorization') });
      const answer = answers[`${method} ${url.replace(MASSED_API, '')}`] ?? { status: 404, body: { message: 'not found' } };
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }) as typeof fetch;
    return { fn, calls };
  }

  it('reads the inventory, launches with image 84 and the boot command, and sees a gone VM as null', async () => {
    const fake = fakeFetch({
      'GET /gpu-inventory': { status: 200, body: { gpu_inventory: { gpu_4x_6000_ada: { instance_type: { price_cents_per_hour: 316 }, capacity_available: 2 } } } },
      'POST /instance/launch': { status: 202, body: { response: 'uuid-1', warning: '' } },
      'GET /instance/uuid-1': { status: 200, body: { runningInstance: { uuid: 'uuid-1', status: 'Running', ip: '1.2.3.4', region: { name: 'us-central-2', description: 'Kansas City, MO' } } } },
      'GET /instance/uuid-2': { status: 200, body: { runningInstance: { uuid: 'uuid-2', status: 'Terminated', ip: null } } },
      // O formato que a API de verdade devolve (16/10/2026): uma lista.
      'GET /instance/uuid-4': { status: 200, body: { runningInstances: [{ uuid: 'uuid-4', status: 'Running', ip: '203.0.113.20', region: { name: 'us-central-6', description: 'Kansas City, MO' } }] } },
      'GET /instance/uuid-5': { status: 200, body: { runningInstances: [] } },
      'POST /instance/terminate': { status: 202, body: { response: { data: { terminated_instances: [] } } } },
    });
    const cloud = massed({ apiKey: 'secret-key', sshKeys: ['my laptop'], fetch: fake.fn });
    expect(await cloud.inventory()).toEqual({ gpu_4x_6000_ada: { cents: 316, available: 2 } });
    expect(await cloud.launch({ product: 'gpu_4x_6000_ada', name: 'rendecloud01', command: 'bash -c x', maxCents: 316 })).toBe('uuid-1');
    expect(fake.calls[1]?.body).toEqual({ imageId: 84, productName: 'gpu_4x_6000_ada', regionName: 'any', instanceName: 'rendecloud01', command: 'bash -c x', sshKeys: ['my laptop'] });
    expect(fake.calls[1]?.auth).toBe('Bearer secret-key');
    expect(await cloud.instance('uuid-1')).toEqual({ id: 'uuid-1', status: 'Running', ip: '1.2.3.4', region: 'Kansas City, MO' });
    expect(await cloud.instance('uuid-2')).toBeNull();
    expect(await cloud.instance('uuid-3')).toBeNull();
    expect(await cloud.instance('uuid-4')).toEqual({ id: 'uuid-4', status: 'Running', ip: '203.0.113.20', region: 'Kansas City, MO' });
    expect(await cloud.instance('uuid-5')).toBeNull();
    await expect(cloud.terminate('uuid-1')).resolves.toBeUndefined();
  });

  it('says what Massed refused, never the key', async () => {
    const fake = fakeFetch({ 'POST /instance/launch': { status: 400, body: { message: 'Insufficient capacity' } } });
    const cloud = massed({ apiKey: 'secret-key', sshKeys: [], fetch: fake.fn });
    const error = await cloud.launch({ product: 'gpu_4x_6000_ada', name: 'x', command: 'y', maxCents: 316 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CloudProviderError);
    expect((error as Error).message).toBe('Massed refused to create the VM (HTTP 400): Insufficient capacity.');
    expect((error as Error).message).not.toContain('secret-key');
  });

  it('is off without the key, and names the VM with letters and numbers only', () => {
    expect(massedFromEnv({})).toBeUndefined();
    expect(massedFromEnv({ MASSED_API_KEY: '  ' })).toBeUndefined();
    expect(massedFromEnv({ MASSED_API_KEY: 'k' })?.name).toBe('massed');
    // As duas juntas (30/10/2026): o padrão é a Massed; o pedido vale se o servidor tem; sem nenhuma, nada.
    const both = cloudsFromEnv({ MASSED_API_KEY: 'k', SHADEFORM_API_KEY: 's' });
    expect(Object.keys(both)).toEqual(['massed', 'shadeform']);
    expect(pickCloud(both)?.name).toBe('massed');
    expect(pickCloud(both, 'shadeform')?.name).toBe('shadeform');
    expect(pickCloud(both, 'aws')?.name).toBe('massed');
    const onlyShadeform = cloudsFromEnv({ SHADEFORM_API_KEY: 's' });
    expect(pickCloud(onlyShadeform, 'massed')?.name).toBe('shadeform');
    expect(cloudsFromEnv({})).toEqual({});
    expect(pickCloud({})).toBeUndefined();
    expect(instanceNameFor('CLOUD-01')).toBe('rendecloud01');
  });
});

describe('the Shadeform API client (29/10/2026)', () => {
  // Um pedaço do `GET /instances/types` de verdade (29/10/2026), com os casos que o Rende pula.
  const TYPES = {
    instance_types: [
      { cloud: 'hyperstack', shade_instance_type: 'L40x4', gpu_type: 'L40', num_gpus: 4, hourly_price: 400, deployment_type: 'vm', configuration: { os_options: ['ubuntu22.04_cuda12.2_shade_os', 'ubuntu22.04_cuda12.8_shade_os', 'ubuntu24.04_cuda12.8_shade_os'] }, availability: [{ region: 'montreal-canada-2', available: true, rental_type: 'on_demand' }, { region: 'oslo-norway-1', available: false, rental_type: 'on_demand' }] },
      { cloud: 'massedcompute', shade_instance_type: 'L40x4', gpu_type: 'L40', num_gpus: 4, hourly_price: 396, deployment_type: 'vm', configuration: { os_options: ['ubuntu22.04_cuda13.0_shade_os'] }, availability: [{ region: 'desmoines-usa-1', available: true, rental_type: 'on_demand' }] },
      { cloud: 'verda', shade_instance_type: 'L40x4', gpu_type: 'L40', num_gpus: 4, hourly_price: 520, deployment_type: 'vm', configuration: { os_options: ['ubuntu22.04_cuda12.4_shade_os'] }, availability: [{ region: 'helsinki-finland-1', available: true }] },
      // Spot, bare metal, sem Ubuntu 22.04 nem 24.04, sem RT core: fora.
      { cloud: 'cheap', shade_instance_type: 'L40x4', gpu_type: 'L40', num_gpus: 4, hourly_price: 100, deployment_type: 'vm', configuration: { os_options: ['ubuntu22.04_cuda12.2_shade_os'] }, availability: [{ region: 'x-1', available: true, rental_type: 'spot' }] },
      { cloud: 'metal', shade_instance_type: 'L40x4', gpu_type: 'L40', num_gpus: 4, hourly_price: 200, deployment_type: 'baremetal', configuration: { os_options: ['ubuntu22.04_cuda12.2_shade_os'] }, availability: [{ region: 'x-2', available: true, rental_type: 'on_demand' }] },
      { cloud: 'old', shade_instance_type: 'L40x4', gpu_type: 'L40', num_gpus: 4, hourly_price: 300, deployment_type: 'vm', configuration: { os_options: ['ubuntu20.04_cuda12.2_shade_os'] }, availability: [{ region: 'x-3', available: true, rental_type: 'on_demand' }] },
      { cloud: 'lambdalabs', shade_instance_type: 'H100x4', gpu_type: 'H100', num_gpus: 4, hourly_price: 996, deployment_type: 'vm', configuration: { os_options: ['ubuntu22.04_cuda12.4_shade_os'] }, availability: [{ region: 'us-east-1', available: true, rental_type: 'on_demand' }] },
      // A 8× RTX 5090 só vem com o 24.04 (29/10/2026): entra, com o WebKit 4.0 do 22.04 trazido pelo script.
      { cloud: 'excesssupply', shade_instance_type: 'RTX5090x8_3', gpu_type: 'RTX5090', num_gpus: 8, hourly_price: 560, deployment_type: 'vm', configuration: { os_options: ['ubuntu24.04_cuda12.8_shade_os'] }, availability: [{ region: 'casper-usa-2', available: true, rental_type: 'on_demand' }] },
    ],
  };

  function fakeFetch(answer: (method: string, path: string, body: unknown) => { status: number; body: unknown }) {
    const calls: Array<{ method: string; path: string; body: unknown; key: string | null }> = [];
    const fn = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input).replace(SHADEFORM_API, '');
      const method = init?.method ?? 'GET';
      const body = init?.body === undefined ? null : JSON.parse(String(init.body));
      calls.push({ method, path, body, key: new Headers(init?.headers).get('x-api-key') });
      const reply = answer(method, path, body);
      return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status });
    }) as typeof fetch;
    return { fn, calls };
  }

  it('reads the stock by GPU and count: the cheapest on-demand VM with Ubuntu 22.04 or 24.04, and in how many places', async () => {
    const fake = fakeFetch(() => ({ status: 200, body: TYPES }));
    expect(await shadeform({ apiKey: 'sf-key', fetch: fake.fn }).inventory()).toEqual({
      gpu_4x_l40: { cents: 396, available: 3 },
      gpu_8x_rtx5090: { cents: 560, available: 1 },
    });
    expect(fake.calls[0]).toMatchObject({ method: 'GET', path: '/instances/types', key: 'sf-key' });
    expect(pickOs(['ubuntu22.04_cuda12.2_shade_os', 'ubuntu22.04_cuda12.10_shade_os', 'ubuntu24.04_cuda12.8_shade_os'])).toBe('ubuntu22.04_cuda12.10_shade_os');
    expect(pickOs(['ubuntu24.04_cuda12.8_shade_os', 'ubuntu22.04_cuda12.2_shade_os'])).toBe('ubuntu22.04_cuda12.2_shade_os');
    expect(pickOs(['ubuntu24.04_cuda12.8_shade_os'])).toBe('ubuntu24.04_cuda12.8_shade_os');
    expect(pickOs(['ubuntu20.04_cuda12.2_shade_os'])).toBeNull();
  });

  it('launches the cheapest place within the price seen, with the boot command as a root script; a refusal passes to the next one', async () => {
    const fake = fakeFetch((method, path, body) => {
      if (path === '/instances/types') return { status: 200, body: TYPES };
      if (path === '/instances/create') return (body as { cloud: string }).cloud === 'massedcompute' ? { status: 409, body: { error: 'Out of capacity', error_code: 'capacity' } } : { status: 200, body: { id: 'sf-1' } };
      return { status: 404, body: 'not found' };
    });
    const cloud = shadeform({ apiKey: 'sf-key', sshKeyId: 'key-1', fetch: fake.fn });
    expect(await cloud.launch({ product: 'gpu_4x_l40', name: 'rendecloud01', command: "bash -c 'x'", maxCents: 400 })).toBe('sf-1');
    const creates = fake.calls.filter((call) => call.path === '/instances/create');
    expect(creates.map((call) => (call.body as { cloud: string }).cloud)).toEqual(['massedcompute', 'hyperstack']);
    expect(creates[1]?.body).toEqual({
      cloud: 'hyperstack',
      region: 'montreal-canada-2',
      shade_instance_type: 'L40x4',
      shade_cloud: true,
      name: 'rendecloud01',
      os: 'ubuntu22.04_cuda12.8_shade_os',
      launch_configuration: { type: 'script', script_configuration: { base64_script: launchScript("bash -c 'x'") } },
      tags: ['rende'],
      ssh_key_id: 'key-1',
    });
    expect(Buffer.from(launchScript("bash -c 'x'"), 'base64').toString('utf8')).toBe("#!/bin/bash\nbash -c 'x'\n");
    // Mais caro que o preço visto (a Verda, US$ 5,20): não cria.
    const pricey = await cloud.launch({ product: 'gpu_4x_l40', name: 'x', command: 'y', maxCents: 300 }).catch((caught: unknown) => caught);
    expect((pricey as Error).message).toBe('Shadeform has none of these GPUs free at this price right now.');
  });

  it('sees the VM (gone when deleted or deleting), deletes it, and says what Shadeform refused, never the key', async () => {
    const fake = fakeFetch((method, path) => {
      if (path === '/instances/sf-1/info') return { status: 200, body: { id: 'sf-1', status: 'active', ip: '198.51.100.2', cloud: 'hyperstack', region: 'montreal-canada-2' } };
      if (path === '/instances/sf-2/info') return { status: 200, body: { id: 'sf-2', status: 'deleting', ip: '198.51.100.3', cloud: 'hyperstack', region: 'montreal-canada-2' } };
      if (path === '/instances/sf-1/delete') return { status: 200, body: '' };
      if (path === '/instances/sf-2/delete') return { status: 409, body: { error: 'already deleting', error_code: 'state' } };
      if (path === '/instances/types') return { status: 401, body: { error: 'Invalid API key', error_code: 'auth' } };
      return { status: 404, body: 'not found' };
    });
    const cloud = shadeform({ apiKey: 'sf-key', fetch: fake.fn });
    expect(await cloud.instance('sf-1')).toEqual({ id: 'sf-1', status: 'active', ip: '198.51.100.2', region: 'hyperstack montreal-canada-2' });
    expect(await cloud.instance('sf-2')).toBeNull();
    expect(await cloud.instance('sf-9')).toBeNull();
    await expect(cloud.terminate('sf-1')).resolves.toBeUndefined();
    await expect(cloud.terminate('sf-2')).resolves.toBeUndefined();
    await expect(cloud.terminate('sf-9')).resolves.toBeUndefined();
    const error = await cloud.inventory().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CloudProviderError);
    expect((error as Error).message).toBe('Shadeform refused to list the GPUs (HTTP 401): Invalid API key.');
    expect((error as Error).message).not.toContain('sf-key');
  });

  it('reads the account balance in cents, negative too (19/11/2026: at -US$ 0.30 it deleted the VMs)', async () => {
    let balance: unknown = '-0.3004490863';
    const fake = fakeFetch((method, path) => (path === '/account' ? { status: 200, body: { id: 'acc', balance, hourly_burn: '0', email: 'x@y' } } : { status: 404, body: 'not found' }));
    const cloud = shadeform({ apiKey: 'sf-key', fetch: fake.fn });
    expect(await cloud.balanceCents?.()).toBe(-30);
    balance = '123.456';
    expect(await cloud.balanceCents?.()).toBe(12346);
    balance = undefined;
    await expect(cloud.balanceCents?.()).rejects.toThrow('Shadeform did not say the account balance.');
  });
});
