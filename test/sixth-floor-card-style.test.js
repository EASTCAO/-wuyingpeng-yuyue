const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const source = fs.readFileSync('studio-layout.js', 'utf8');
const styles = fs.readFileSync('studio-layout.css', 'utf8');

const CARD = String.raw`\.preview-floor-map-sixth-floor \.sixth-floor-layout-card\.preview-scene-card`;

function rule(selector) {
    return styles.match(new RegExp(`${selector}\\s*\\{([\\s\\S]*?)\\n\\}`));
}

// 把 background 拆成一层层渐变。卡面是叠出来的（状态色 / 高光 / 玻璃本体 / 颗粒），
// 正则一把梭会把高光那层的透明端点当成"玻璃的一档"，量出错误的透过率。
function gradientLayers(declaration) {
    const layers = [];
    const opener = /(?:linear|radial)-gradient\(/g;
    let match;
    while ((match = opener.exec(declaration))) {
        let depth = 1;
        let i = opener.lastIndex;
        for (; i < declaration.length && depth > 0; i++) {
            if (declaration[i] === '(') depth++;
            else if (declaration[i] === ')') depth--;
        }
        layers.push(declaration.slice(opener.lastIndex, i - 1));
        opener.lastIndex = i;
    }
    return layers;
}

function rgbaStops(layer) {
    return [...layer.matchAll(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/g)]
        .map(match => ({ rgb: [1, 2, 3].map(i => Number(match[i])), alpha: Number(match[4]) }));
}

// 玻璃本体 = 唯一那一层"每一档都半透明"的渐变。
// 高光层必然有一档是全透明的（它得淡出），据此把两者分开。
function glassBody(cardRule) {
    const bg = cardRule[1].match(/background:([\s\S]*?);/);
    assert.ok(bg, '没有找到卡面背景');
    const bodies = gradientLayers(bg[1])
        .map(rgbaStops)
        .filter(stops => stops.length >= 2 && stops.every(s => s.alpha > 0 && s.alpha < 1));
    assert.equal(bodies.length, 1,
        `应当正好有一层"每档都半透明"的玻璃本体，实际 ${bodies.length} 层`);
    return bodies[0];
}

test('6F 卡面统一成同一套透明毛玻璃，不再按景着色', () => {
    const glass = rule(CARD);
    assert.ok(glass, '没有找到 6F 卡面规则');
    assert.match(glass[1], /linear-gradient\(/, '卡面应是一层渐变');
    assert.match(glass[1], /backdrop-filter:\s*blur\(\d+px\)/,
        '毛玻璃必须靠 backdrop-filter 把背后的画布糊开');

    const bg = glass[1].match(/background:([\s\S]*?);/);
    assert.ok(bg, '没有找到 6F 卡面背景');

    // 22 张卡共用这一套配方。卡面里只允许出现 --state-wash 一个变量——
    // 出现别的 var() 就意味着又能按景漂移，摆在一起又会花。
    const vars = [...new Set([...bg[1].matchAll(/var\((--[a-z0-9-]+)/g)].map(match => match[1]))];
    assert.deepEqual(vars, ['--state-wash'],
        `卡面只能引用 --state-wash 叠状态色，实际引用了 ${vars.join(', ') || '（无）'}`);

    // "透明"是这版的关键：全不透明的白卡模糊前后一模一样，等于没有玻璃。
    const stops = glassBody(glass);
    for (const { rgb, alpha } of stops) {
        // 近白冷色：保持参考图那种干净的冷灰，别退回暖黄或深灰。
        assert.ok(Math.min(...rgb) >= 225, `玻璃色 rgb(${rgb}) 太暗，卡面会显脏`);
        assert.ok(rgb[2] >= rgb[0], `玻璃色 rgb(${rgb}) 应偏冷（蓝 >= 红）`);
        assert.ok(alpha > 0 && alpha < 1,
            `玻璃每一档都要半透明（0 < alpha < 1），实际 alpha=${alpha}`);
    }

    // 高光扫过：玻璃最强的识别线索，缺了它就只是"一张更白的卡"。
    const sheens = gradientLayers(bg[1]).filter(layer => /rgba\(\s*255,\s*255,\s*255,\s*0(?:\.0+)?\s*\)/.test(layer));
    assert.ok(sheens.length >= 1, '卡面应有一层从亮到全透明的高光扫过');

    // 按景的身份色整体退场，不留半截定义。
    assert.doesNotMatch(styles, /--scene-tint\s*:/, '按景身份色的定义应已整体移除');

    // 色斑铺满整卡之后，原来的"右下角一团柔光"必须撤掉，否则两层色会发脏。
    assert.doesNotMatch(styles, /radial-gradient\(\s*128% 140%/);
});

test('毛玻璃卡面必须明显亮于画布，否则卡片会溶进背景', () => {
    // 半透明卡在平涂画布上面临一个硬约束：alpha 越低，合成出来的颜色越接近画布。
    // 低到一定程度，卡片就只剩一圈边框、右下角直接和背景连成一片——那就不像卡片了。
    // 这条把"卡片最暗处仍要明显亮于画布"钉住，避免以后为了"更透"把卡片调没。
    const canvas = styles.match(
        /\.studio-booking-page \.list-view\.real-scene-active,\s*\n\.sixth-floor-canvas-viewport\s*\{\s*\n\s*background:\s*(#[0-9A-Fa-f]{6})/
    );
    assert.ok(canvas, '没有找到 6F 画布底色');
    const backdrop = [1, 3, 5].map(i => parseInt(canvas[1].slice(i, i + 2), 16));

    // 只算"玻璃本体"那几档的合成：高光扫过和颗粒不改本体的透过率下限。
    const stops = glassBody(rule(CARD));
    const composites = stops.map(({ rgb, alpha }) =>
        rgb.map((channel, i) => channel * alpha + backdrop[i] * (1 - alpha)));

    // 用标准的相对亮度（含 sRGB 传递函数），结果落在 0~1。
    // 别用 0~255 的加权和当亮度：那不是亮度，算出来的差值也没有可解释的量纲。
    const channel = v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const luminance = rgb => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);

    const darkest = composites.reduce((a, b) => (luminance(a) <= luminance(b) ? a : b));
    const gap = luminance(darkest) - luminance(backdrop);

    // 下限 0.04：当前设计的最透一档仍明显高于画布，说明这个下限卡得住
    // 又不过分——再往下调玻璃就会溶进画布（alpha 0.3 时只剩约 0.024，会被拦下）。
    // 卡片另有边框和棱光帮忙定形，所以这里不需要很高的差值。
    assert.ok(gap >= 0.04,
        `卡面最暗处 rgb(${darkest.map(v => v.toFixed(0))}) 只比画布亮 ${gap.toFixed(3)}（相对亮度），` +
        '再透就会溶进背景、只剩一圈边框');
});

test('毛玻璃配方对 22 张卡一视同仁，状态靠 --state-wash 叠色而不是换卡面', () => {
    // 玻璃只有一份配方，写在"不带状态类"的选择器上，四种状态共用。
    // 状态若各自另写 background，卡面质感就分裂成四种，摆在一起会乱。
    assert.ok(rule(CARD), '玻璃配方应写在所有 6F 卡片上');

    for (const state of ['partial', 'full', 'ended']) {
        const stateRule = rule(String.raw`${CARD}\.${state}`);
        assert.ok(stateRule, `${state} 应有自己的状态色规则`);
        assert.match(stateRule[1], /--state-wash:\s*(rgba\(|#)/,
            `${state} 应通过 --state-wash 叠一层状态色`);
        assert.doesNotMatch(stateRule[1], /background:/,
            `${state} 不该另写卡面背景，否则会盖掉毛玻璃`);
    }

    // 可预约 = 不叠色，玻璃原样透出来（基类的 --state-wash 是全透明的）。
    // 锚 ^：不锚的话会先匹配到 `.preview-floor-map-sixth-floor .preview-scene-card {`，
    // 那是画布规则不是基类。
    const base = styles.match(/^\.preview-scene-card\s*\{([\s\S]*?)\n\}/m);
    assert.ok(base, '没有找到卡片基类规则');
    assert.match(base[1], /--state-wash:\s*rgba\(\s*255,\s*255,\s*255,\s*0\s*\)\s*0%/,
        '可预约卡不应叠任何状态色，否则玻璃会被染上一层底灰');

    // 状态之间必须有层次。部分预约靠暖色渐变、已约满靠近黑、已过期靠浅灰区分。
    const washAlpha = state => {
        const found = rule(String.raw`${CARD}\.${state}`)[1]
            .match(/--state-wash:\s*rgba\([^)]*?([\d.]+)\s*\)/);
        return found ? Number(found[1]) : NaN;
    };
    const full = washAlpha('full');
    const ended = washAlpha('ended');
    assert.ok(full > ended, `已约满(${full})应比已过期(${ended})更重`);
    assert.ok(ended > 0, '已过期要有可见的状态色');

    const washRgb = state => {
        const found = rule(String.raw`${CARD}\.${state}`)[1]
            .match(/--state-wash:\s*rgba\(\s*(\d+),\s*(\d+),\s*(\d+),/);
        return found ? found.slice(1).map(Number) : [];
    };
    const fullRgb = washRgb('full');
    assert.ok(Math.max(...fullRgb) <= 40 && Math.max(...fullRgb) - Math.min(...fullRgb) <= 12,
        `已约满应使用近黑中性色，实际 rgb(${fullRgb})`);

    // 部分预约是唯一实色铺满的状态：橙色一掺白就发粉发浊，跟参考稿差一整档明度，
    // 所以这里刻意不留透明度，用和场地总览完全相同的那组珊瑚橙。
    const partialRule = rule(String.raw`${CARD}\.partial`)[1];
    assert.match(partialRule, /#FF716B[\s\S]*#FFA45D[\s\S]*#FFC154/,
        '部分预约应铺满场地总览那组珊瑚橙实色，不掺白');
    const partialWash = partialRule.match(/--state-wash:([\s\S]*?);/);
    assert.ok(partialWash, '没有找到部分预约状态色');
    assert.doesNotMatch(partialWash[1], /rgba\(/,
        '部分预约的状态色不应带透明度，否则会被玻璃白层冲淡');
    assert.match(partialRule, /--card-border:\s*#FF805C;/,
        '部分预约的描边应和图例使用同一暖珊瑚色，不能继承天青蓝灰边');
    assert.match(partialRule, /border-color:\s*#FF805C;/,
        '部分预约的最终边框色应直接落到暖珊瑚色，避免被后续状态变量污染');
    assert.doesNotMatch(partialRule, /0\s+0\s+0\s+1px/,
        '部分预约不应再叠一圈独立的深色硬边');

    const partialEdge = rule(String.raw`${CARD}\.partial::after`);
    assert.ok(partialEdge, '没有找到部分预约的专属棱光规则');
    assert.doesNotMatch(partialEdge[1], /116,\s*132,\s*154/,
        '部分预约的底右棱光不能使用冷灰色，否则橙色边缘会发灰');
    assert.doesNotMatch(partialEdge[1], /inset\s+0\s+0\s+0\s+1px/,
        '部分预约不应再保留深色内描边');

    const partialLegend = rule(String.raw`\.preview-legend-swatch\.partial`);
    assert.ok(partialLegend, '没有找到部分预约图例');
    assert.match(partialLegend[1], /border-color:\s*#FF805C;/,
        '部分预约图例应与卡片使用同一条暖珊瑚色边框');
    assert.match(partialLegend[1], /#FF716B[\s\S]*#FFA45D[\s\S]*#FFC154/,
        '部分预约图例应和卡片使用同一组珊瑚橙渐变');
});

test('6F 已约满卡使用深色居中样式和胶囊状态', () => {
    const state = rule(String.raw`${CARD}\.full`);
    assert.ok(state, '没有找到已约满卡的状态规则');
    assert.match(state[1], /--card-edge:\s*#101113;/,
        '已约满卡的底部边缘应使用中性深黑色');
    assert.match(state[1], /--card-border:\s*#17181A;/,
        '已约满卡的描边应与黑色卡面融合，不能再出现灰边');

    const fullEdge = rule(String.raw`${CARD}\.full::before,\s*\n${CARD}\.full::after`);
    assert.ok(fullEdge, '没有找到已约满卡的中性边缘覆盖规则');
    assert.match(fullEdge[1], /box-shadow:\s*none;/,
        '已约满卡不应继续叠加带白色高光的冷灰内棱光');

    const info = rule(String.raw`${CARD}\.full \.preview-scene-info`);
    assert.ok(info, '没有找到已约满卡的信息区规则');
    assert.match(info[1], /display:\s*flex;/);
    assert.match(info[1], /flex-direction:\s*column;/);
    assert.match(info[1], /align-items:\s*center;/);
    assert.match(info[1], /justify-content:\s*center;/);
    assert.match(info[1], /gap:\s*16px;/);

    const title = rule(String.raw`${CARD}\.full h4`);
    assert.ok(title, '没有找到已约满卡的景名规则');
    assert.match(title[1], /color:\s*#F7F7F8;/);

    const label = rule(String.raw`${CARD}\.full \.preview-scene-full-label`);
    assert.ok(label, '没有找到已约满卡的胶囊规则');
    assert.match(label[1], /position:\s*static;/);
    assert.match(label[1], /border-radius:\s*var\(--radius-pill\);/);
    assert.match(label[1], /background:\s*#4A4D52;/);
    assert.match(label[1], /color:\s*#F0F1F3;/);
});

test('6F 文字排版保持居中，不再改成左下角', () => {
    // 参考图的左下角标题块已被用户否掉，这里锁住旧版：标题居中、无分隔线、无标签。
    assert.doesNotMatch(styles, new RegExp(String.raw`${CARD}\s*\{[^}]*justify-content:\s*flex-end`));
    assert.doesNotMatch(styles, /preview-scene-code/);
    assert.doesNotMatch(styles, /border-top:\s*1px solid rgba\(37, 43, 51/);

    // 卡片本身仍由基类的居中规则排版。
    assert.match(styles, /\.preview-scene-card\s*\{[\s\S]*?justify-content:\s*center/);
    assert.match(styles, /\.preview-scene-card h4\s*\{[\s\S]*?text-align:\s*center/);
});

test('6F 部分预约的竖排景名按文字取高，给进度条留出空间', () => {
    const title = rule(String.raw`${CARD}\.partial\.is-vertical-title h4,\s*\n${CARD}\.full\.is-vertical-title h4`);
    assert.ok(title, '部分预约与已约满的竖排卡片都要覆盖标题高度');
    assert.match(title[1], /height:\s*auto;/);
});

test('6F 卡片不带编号，也不带装饰标签', () => {
    assert.doesNotMatch(source, /preview-scene-code|SCENE \//);
    assert.doesNotMatch(source, /preview-scene-number/);
    // 7F 走同一套卡片渲染，同样不能多出编号。
    assert.doesNotMatch(source, /class="[^"]*preview-scene-(code|number)/);
});

test('6F 卡片悬停有可见反馈，且入场动画不会锁死位移', () => {
    const base = styles.match(/^\.preview-scene-card\s*\{([\s\S]*?)\n\}/m);
    assert.ok(base, '没有找到卡片基类规则');
    assert.match(base[1], /animation:\s*preview-card-enter\s+320ms\s+ease\s+backwards;/,
        '入场动画必须用 backwards，动画结束后才能应用悬停 transform');

    const hover = styles.match(
        /\.preview-floor-map-sixth-floor \.sixth-floor-layout-card\.preview-scene-card:hover,\s*\n\s*\.preview-floor-map-sixth-floor \.sixth-floor-layout-card\.preview-scene-card:focus\s*\{([\s\S]*?)\n\s*\}/
    );
    assert.ok(hover, '没有找到 6F 卡片悬停规则');
    assert.match(hover[1], /z-index:\s*\d+;/, '悬停时应提升层级，避免抬升部分被相邻卡片遮住');
    assert.match(hover[1], /border-color:\s*color-mix\(/, '悬停时应提亮边框');
    assert.match(hover[1], /transform:\s*translateY\(-4px\)\s*scale\(1\.012\);/,
        '悬停时应向上抬升并轻微放大');

    const reducedMotion = styles.match(
        /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.preview-floor-map-sixth-floor \.sixth-floor-layout-card\.preview-scene-card:hover,[\s\S]*?\.preview-floor-map-sixth-floor \.sixth-floor-layout-card\.preview-scene-card:active\s*\{([\s\S]*?)\n\s*\}/
    );
    assert.ok(reducedMotion, '减少动态效果模式下应覆盖 6F 卡片位移');
    assert.match(reducedMotion[1], /transform:\s*none;/);
});
