import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildJanEmbedData,
  fetchGeminiJan,
  geminiCooldownRemainingMs,
  lookupJan,
  parseGeminiJanResponse
} from '../src/janLookup.js';

const JAN = '5420058044514';

function geminiResponse(text, annotations = null) {
  const firstLineEnd = text.indexOf('\n');
  return {
    steps: [
      {
        type: 'google_search_call',
        arguments: { queries: [JAN, '0' + JAN] }
      },
      {
        type: 'model_output',
        content: [{
          type: 'text',
          text,
          annotations: annotations ?? [{
            type: 'url_citation',
            url: 'https://example.be/product',
            title: 'example.be',
            start_index: 0,
            end_index: firstLineEnd === -1 ? text.length : firstLineEnd
          }]
        }]
      }
    ]
  };
}

function identifiedResponse() {
  return geminiResponse([
    '商品名: Example Belgian Product 250g',
    'ブランド: Example Brand',
    '根拠: コード ' + JAN + ' がこの商品に対応する'
  ].join('\n'));
}

test('gemini request uses google search grounding and parses a cited exact-code match', async () => {
  let request = null;
  const result = await fetchGeminiJan(JAN, 'test-key', {
    fetchFn: async (url, init) => {
      request = { url, init };
      return { ok: true, status: 200, json: async () => identifiedResponse() };
    }
  });
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(request.init.headers['x-goog-api-key'], 'test-key');
  const body = JSON.parse(request.init.body);
  assert.equal(body.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(body.tools, [{ type: 'google_search' }]);
  assert.equal(body.store, false);
  assert.match(body.input, new RegExp(JAN));
  assert.match(body.input, /05420058044514/);
  assert.equal(result.name, 'Example Belgian Product 250g');
  assert.equal(result.maker, 'Example Brand');
  assert.equal(result.source, 'Gemini（Google検索・推定）');
  assert.equal(result.doNotCache, true);
  assert.deepEqual(result.searchSuggestions, [JAN, '0' + JAN]);
  assert.equal(result.citations[0].url, 'https://example.be/product');
});

test('gemini is only a fallback after other sources miss and its result is not cached', async () => {
  const cache = {};
  let geminiCalls = 0;
  const options = {
    geminiApiKey: 'test-key',
    cache,
    fetchJsonFn: async () => ({ status: 0 }),
    fetchGeminiFn: async () => {
      geminiCalls += 1;
      return { ok: true, status: 200, json: async () => identifiedResponse() };
    }
  };
  const first = await lookupJan(JAN, options);
  const second = await lookupJan(JAN, options);
  assert.equal(first.source, 'Gemini（Google検索・推定）');
  assert.equal(second.source, 'Gemini（Google検索・推定）');
  assert.equal(geminiCalls, 2);
  assert.equal(cache[JAN], undefined);
});

test('gemini is not called when an earlier source finds the product', async () => {
  let geminiCalls = 0;
  const result = await lookupJan('4987035348702', {
    yahooAppId: 'y',
    geminiApiKey: 'test-key',
    fetchJsonFn: async (url) => {
      if (url.includes('yahooapis')) {
        return { hits: [{ name: 'ポカリスエット 500ml', price: 158, janCode: '4987035348702', brand: { name: '大塚製薬' } }] };
      }
      return { status: 0 };
    },
    fetchGeminiFn: async () => {
      geminiCalls += 1;
      throw new Error('must not be called');
    }
  });
  assert.equal(result.source, 'Yahoo!ショッピング');
  assert.equal(geminiCalls, 0);
});

test('gemini answers without a citation or exact code are rejected', () => {
  const noCitation = geminiResponse([
    '商品名: Example Belgian Product 250g',
    'ブランド: Example Brand',
    '根拠: コード ' + JAN + ' がこの商品に対応する'
  ].join('\n'), []);
  assert.equal(parseGeminiJanResponse(noCitation, JAN), null);

  const noExactCode = geminiResponse([
    '商品名: Example Belgian Product 250g',
    'ブランド: Example Brand',
    '根拠: ベルギーの商品らしい'
  ].join('\n'));
  assert.equal(parseGeminiJanResponse(noExactCode, JAN), null);
  assert.equal(parseGeminiJanResponse(geminiResponse('不明'), JAN), null);
});

test('gemini embed shows the grounded text, citations and search suggestions', () => {
  const result = parseGeminiJanResponse(identifiedResponse(), JAN);
  const data = buildJanEmbedData(result);
  assert.match(data.description, /商品名: Example Belgian Product/);
  const byName = Object.fromEntries(data.fields.map((field) => [field.name, field.value]));
  assert.match(byName['出典'], /https:\/\/example\.be\/product/);
  assert.match(byName['Google検索候補'], /google\.com\/search\?q=5420058044514/);
  assert.match(data.footer, /価格・画像は未確認/);
});

test('a gemini quota failure trips the breaker without sinking the lookup', async () => {
  let geminiCalls = 0;
  const options = {
    geminiApiKey: 'test-key',
    fetchJsonFn: async () => ({ status: 0 }),
    fetchGeminiFn: async () => {
      geminiCalls += 1;
      return { ok: false, status: 429, json: async () => ({}) };
    }
  };
  assert.equal(await lookupJan(JAN, options), null);
  assert.ok(geminiCooldownRemainingMs() > 0);
  assert.equal(await lookupJan('4901234567890', options), null);
  assert.equal(geminiCalls, 1);
});
