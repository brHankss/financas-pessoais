// Read card statements locally (PDF & CSV).
// Handles multi-column Brazilian bank PDFs, filters out non-purchase lines (limits, subtotals,
// payments, future installments), detects cardholder / additional-card sections, and generates
// deterministic occurrence-indexed deduplication keys matching src/lib/dedup.ts.
window.StatementReader = (() => {
  const months = 'jan fev mar abr mai jun jul ago set out nov dez'.split(' ');
  const datePattern = /^(\d{1,2})(?:\s*[/.-]\s*|\s+(?:de\s+)?)(\d{1,2}|(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-zç]*)(?:(?:\s*[/.-]\s*|\s+(?:de\s+)?)(\d{4}|\d{2}))?\.?(?:\s+|$)/i;
  const isoDateExact = /^(\d{4})-(\d{2})-(\d{2})/;
  const brDateExact = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/;
  // Monetary value at end of line: must be preceded by start/space/R$/sign and NOT followed by %.
  const moneyEndPattern = /(?:^|[\s(])(?:R\$\s*)?(-?\s*(?:\d{1,3}(?:\.\d{3})+|\d{1,6}),\d{2})\s*(?:BRL\s*)?([CD+-])?$/i;
  // Parcel pattern: "02/10", "2/6", "Parc 2/5", "Parcela 3 de 12".
  const installmentPattern = /(?:\b(?:parc(?:ela)?\.?)\s*)?\b(\d{1,2})\s*(?:\/|\bde\b)\s*(\d{1,2})\b/i;

  function stripAccents(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function cleanLower(s) {
    return stripAccents(s).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function monthFromToken(token) {
    const num = Number(token);
    if (Number.isInteger(num) && num >= 1 && num <= 12) return num;
    const prefix = stripAccents(token).toLowerCase().slice(0, 3);
    return months.indexOf(prefix) + 1;
  }

  function extractInstallment(raw) {
    const trimmed = String(raw || '').trim();
    // Avoid mistaking embedded dates like "em 05/11" for installment 5/11
    const withoutEmbeddedDates = trimmed.replace(/\b(?:em|dia|data)\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gi, '');
    const part = withoutEmbeddedDates.match(installmentPattern);
    if (!part) return { description: trimmed, index: 1, count: 1 };
    const index = Number(part[1]);
    const count = Number(part[2]);
    if (!index || count < 2 || count < index || count > 48) {
      return { description: trimmed, index: 1, count: 1 };
    }
    const description = trimmed
      .replace(part[0], '')
      .replace(/[\s(\-–]+$|^\s*\)\s*|\(\s*\)/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return { description: description || trimmed, index, count };
  }

  const normalize = (s) => {
    const { description } = extractInstallment(s);
    return stripAccents(description).toLowerCase().replace(/[^a-z0-9]/g, '');
  };

  function isIgnoredDescription(desc) {
    const clean = cleanLower(desc);
    if (!clean) return true;
    // Must contain at least 2 letters (rejects bare numbers/barcodes/codes)
    if ((clean.match(/[a-z]/g) || []).length < 2) return true;

    // Limits, withdrawals ceiling, credit lines (NEVER a purchase!)
    if (
      /\blimite(?:s)?\b/.test(clean) ||
      /\bsaque\s+(?:emergencial|credito|disponivel|maximo|total|nacional|internacional|no\s+credito)\b/.test(clean) ||
      /\bdisponivel\s+(?:para\s+)?(?:saque|compras|credito|parcelamento)\b/.test(clean) ||
      /\bcredito\s+pessoal\b/.test(clean)
    ) {
      return true;
    }

    // Totals, subtotals, statement balances, summaries
    if (
      /^(?:sub-?total|total)\b/.test(clean) ||
      /\btotal\s+(?:da\s+fatura|fatura|atual|anterior|geral|nacional|internacional|lancamentos|dos\s+lancamentos|do\s+cartao|cartao|a\s+pagar|parcial|de\s+despesas|de\s+compras|em\s+reais|gasto|gastos|utilizado)\b/.test(clean) ||
      /\bsub-?total\b/.test(clean) ||
      /^(?:valor|saldo)\s+(?:total|da\s+fatura|minimo|do\s+pagamento|anterior|devedor|financiado|rotativo|em\s+aberto|atual|final|restante|liquido)\b/.test(clean) ||
      /^fatura\s+(?:anterior|atual|fechada|em\s+aberto)\b/.test(clean)
    ) {
      return true;
    }

    // Payments, refunds, credits, cashback
    if (
      /\bpagamento\s+(?:recebido|de\s+fatura|da\s+fatura|efetuado|fatura|minimo|em\s+debito|debito\s+automatico|em\s+conta|por\s+pix|via\s+pix)\b/.test(clean) ||
      /\bpagto\.?\s+(?:fatura|debito|recebido|efetuado|minimo)\b/.test(clean) ||
      /^(?:estorno|devolucao|cashback|credito\s+de|credito\s+em\s+fatura|desconto\s+antecipacao|desconto\s+na\s+fatura|ajuste\s+a\s+credito|credito\s+rotativo)\b/.test(clean) ||
      /\bestorno\s+(?:de|da|do)\b/.test(clean) ||
      /\bpagamento\s+minimo\b/.test(clean)
    ) {
      return true;
    }

    // Interest / CET / installment simulations / invoice metadata / boleto
    if (
      /\bparcelamento\s+(?:de\s+fatura|da\s+fatura|facil|automatico|fixo)\b/.test(clean) ||
      /\b(?:cet|custo\s+efetivo|taxa\s+de\s+juros|juros\s+rotativo|juros\s+do\s+rotativo|juros\s+maximo|encargos\s+maximos|encargos\s+financeiros|multa\s+contratual)\b/.test(clean) ||
      /\b(?:data\s+de\s+vencimento|vencimento\s+da\s+fatura|fechamento\s+da\s+fatura|emissao\s+da\s+fatura|melhor\s+dia|ficha\s+de\s+compensacao|codigo\s+de\s+barras|linha\s+digitavel|autenticacao\s+mecanica|sac\s+0800|ouvidoria)\b/.test(clean) ||
      /\bpontos\s+(?:acumulados|expirando|anteriores|resgatados|do\s+mes)\b/.test(clean) ||
      /^vencimento\b|^fechamento\b|^emissao\b/.test(clean)
    ) {
      return true;
    }

    return false;
  }

  function inferCategory(description, remoteCategory) {
    const text = cleanLower(`${remoteCategory || ''} ${description || ''}`);
    if (/(salari|pro-labore|prolabore|holerite|remunerac|rendimento|dividend|payroll|salary)/.test(text)) return 'Salário';
    if (/(ifood|rappi|uber\s*eats|mercado|supermerc|atacad|padaria|acougue|restaur|lanch|cafe|pizza|burger|hortifruti|food|grocer|dining|bakery)/.test(text)) return 'Alimentação';
    if (/(uber|99app|99pop|cabify|posto|combustiv|gasolina|etanol|estacionam|pedagio|sem parar|veloe|metro|onibus|passagem|aerea|latam|gol|azul|transport|taxi|fuel|parking)/.test(text)) return 'Transporte';
    if (/(aluguel|condomin|energia|enel|cemig|copel|light|agua|sabesp|sanepar|gas|internet|vivo|claro|tim|oi|iptu|housing|rent|utilit)/.test(text)) return 'Moradia';
    if (/(farmac|drogaria|droga|raia|pacheco|hospital|clinic|medic|odonto|dentist|exame|laborat|plano de saude|unimed|amil|sulamerica|health|pharmacy|doctor)/.test(text)) return 'Saúde';
    if (/(escola|faculd|univers|curso|udemy|alura|coursera|livro|livraria|educac|mensalidade escolar|education|school)/.test(text)) return 'Educação';
    if (/(netflix|spotify|disney|hbo|max|prime video|amazon prime|youtube|icloud|apple\.com|google one|chatgpt|openai|assinat|subscription|stream)/.test(text)) return 'Assinaturas';
    if (/(cinema|ingresso|teatro|show|viagem|hotel|airbnb|booking|bar|clube|entreten|lazer|entertainment|travel|leisure)/.test(text)) return 'Lazer';
    if (/(amazon|mercado livre|mercadolivre|shopee|shein|magalu|magazine|americanas|casas bahia|renner|riachuelo|zara|nike|adidas|loja|shopping)/.test(text)) return 'Compras';
    return 'Compras';
  }

  function parseDateCell(raw, month) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const iso = s.match(isoDateExact);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const br = s.match(brDateExact);
    if (br) {
      const day = Number(br[1]);
      const m = Number(br[2]);
      const year = br[3]
        ? Number(br[3].length === 2 ? '20' + br[3] : br[3])
        : Number(month.slice(0, 4)) - Number(m > Number(month.slice(5)));
      if (m >= 1 && m <= 12 && day >= 1 && day <= new Date(year, m, 0).getDate()) {
        return `${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
      return null;
    }
    const textDate = (s + ' ').match(datePattern);
    if (textDate) {
      const m = monthFromToken(textDate[2]);
      const year = textDate[3]
        ? Number(textDate[3].length === 2 ? '20' + textDate[3] : textDate[3])
        : Number(month.slice(0, 4)) - Number(m > Number(month.slice(5)));
      const day = Number(textDate[1]);
      if (m >= 1 && m <= 12 && day >= 1 && day <= new Date(year, m, 0).getDate()) {
        return `${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
    return null;
  }

  function parseMoneyCell(raw) {
    let s = String(raw || '').trim();
    if (!s) return null;
    if (/C$/i.test(s) || /%$/.test(s)) return null;
    s = s.replace(/R\$/gi, '').replace(/\s+/g, '').replace(/[D+]$/i, '');
    if (!s || s.startsWith('-') || s.startsWith('(')) return null;
    let val;
    if (/^\d{1,3}(?:\.\d{3})*,\d{1,2}$/.test(s) || /^\d+,\d{1,2}$/.test(s)) {
      val = Number(s.replace(/\./g, '').replace(',', '.'));
    } else if (/^\d{1,3}(?:,\d{3})*\.\d{1,2}$/.test(s) || /^\d+\.\d{1,2}$/.test(s) || /^\d+$/.test(s)) {
      val = Number(s.replace(/,/g, ''));
    } else {
      return null;
    }
    if (!Number.isFinite(val) || val <= 0) return null;
    const cents = Math.round(val * 100);
    return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
  }

  // Clean a detected cardholder name (removing boilerplate words & card numbers)
  function cleanHolderName(raw) {
    let name = String(raw || '')
      .replace(/\b(?:cartao|cartão|titular|adicional|portador|final|numero|número|lancamentos|lançamentos|compras|saques|no|do|da|de|atual|atuais|fisico|físico|virtual|mastercard|visa|elo|amex|black|platinum|infinite|signature|gold|internacional|nacional)\b/gi, ' ')
      .replace(/(?:[•*xX]{2,}\s*)+/g, ' ')
      .replace(/\b\d{4}\b/g, ' ')
      .replace(/[^A-Za-zÀ-ÿ\s]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (name.length < 2) return null;
    // Reject headings that aren't person names
    const low = cleanLower(name);
    if (
      /^(?:resumo|limite|limites|fatura|saldo|total|subtotal|parcelamento|encargos|pagamento|despesas|transacoes|detalhamento|proximas|futuras|brasil|exterior|pontos|beneficios|informacoes|atendimento|outros)$/.test(low) ||
      /\b(?:limite|fatura|parcelamento|vencimento|encargos|juros|pagamento|resumo|boleto|saque|saldo)\b/.test(low)
    ) {
      return null;
    }
    // Title-case nicely
    return name
      .split(' ')
      .filter((w) => w.length >= 2 || /^(e|da|de|do)$/i.test(w))
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ')
      .trim() || null;
  }

  // Detect cardholder / additional card headers inside Brazilian statements
  function detectCardHolderHeader(text) {
    const raw = String(text || '').trim();
    if (!raw || raw.length > 130) return null;
    // Never treat a transaction line (starting with date) or a monetary summary line as a holder header
    if (datePattern.test(raw)) return null;

    const low = cleanLower(raw);
    if (/\b(?:limite|vencimento|fechamento|pagamento\s+minimo|saldo\s+anterior|parcelamento\s+de\s+fatura|total\s+da\s+fatura|sub-?total|valor\s+total|ficha\s+de\s+compensacao)\b/.test(low)) {
      return null;
    }

    const isAdditional = /\badicional\b/i.test(low);
    const isTitularTag = /\btitular\b/i.test(low);

    // Extract last 4 digits if present in card-number patterns
    const last4Match =
      raw.match(/(?:final\s*[:#-]?\s*|[•*xX]{2,}\s*)(\d{4})\b/i) ||
      raw.match(/\b\d{4}\s*(?:[•*xX]{4}\s*){1,2}(\d{4})\b/);
    const cardLast4 = last4Match ? last4Match[1] : null;

    // Pattern A: Explicit "Titular: NOME" / "Adicional: NOME" / "Portador: NOME"
    const explicitLabel = raw.match(/(?:titular|adicional|portador)\s*[:\-–]\s*([^(\d•*]{2,60})/i);
    if (explicitLabel) {
      const holderName = cleanHolderName(explicitLabel[1]);
      if (holderName || cardLast4) {
        return { holderName, cardLast4, isAdditional, isTitular: isTitularTag && !isAdditional };
      }
    }

    // Pattern B: "NOME DO PORTADOR (final 1234)" or "NOME - final 1234" or "NOME •••• 1234"
    // or "Cartão final 1234 - NOME" or "4532 XXXX XXXX 1234 - NOME"
    if (cardLast4) {
      // Remove any trailing monetary total (e.g., "ITALO MATHEUS (final 4321) R$ 1.250,00" on summary)
      const withoutMoney = raw.replace(moneyEndPattern, '').trim();
      const holderName = cleanHolderName(withoutMoney);
      if (holderName || isAdditional || isTitularTag || /\b(?:cartao|cartão|final)\b/i.test(low)) {
        return { holderName, cardLast4, isAdditional, isTitular: isTitularTag && !isAdditional };
      }
    }

    // Pattern C: Standalone "Cartão Adicional - NOME" or "Cartão Titular" without last4
    if ((isAdditional || isTitularTag) && /\b(?:cartao|cartão|portador|titular|adicional)\b/i.test(low) && !moneyEndPattern.test(raw)) {
      const holderName = cleanHolderName(raw);
      return { holderName, cardLast4: null, isAdditional, isTitular: isTitularTag && !isAdditional };
    }

    return null;
  }

  function detectSectionChange(text) {
    const low = cleanLower(text);
    const compact = stripAccents(text).toLowerCase().replace(/[^a-z0-9]/g, '');

    // ONLY ignore sections that contain future-month transactions (which look like purchases!) or boleto.
    // Non-purchase summary/limit boxes (Resumo da fatura, Limites de crédito, Limite de saque) are already
    // rejected line-by-line by isIgnoredDescription() + datePattern, so they must NOT poison later pages!
    if (
      /^(?:comprasparceladasproximasfaturas|parcelasdasproximasfaturas|parcelamentosfuturos|lancamentosfuturos|comprasparaasproximasfaturas|proximasfaturas|demonstrativodeparcelasfuturas|parcelasavencer|fichadecompensacao)/.test(compact) ||
      /\b(?:compras\s+parceladas\s*[-–]?\s*proximas\s+faturas|parcelas\s+a\s+vencer|proximas\s+faturas|lancamentos\s+futuros|parcelas\s+futuras|ficha\s+de\s+compensacao)\b/.test(low)
    ) {
      return 'ignore';
    }

    // Sections to INCLUDE (current bill purchases / table headers)
    if (
      /^(?:lancamentos|transacoes|compras|despesas|detalhamento|movimentacoes|extrato|demonstrativodedespesas|historicodedespesas)/.test(compact) ||
      /\b(?:lancamentos\s*:\s*compras|lancamentos\s+atuais|lancamentos\s+desta\s+fatura|lancamentos\s+no\s+cartao|detalhamento\s+da\s+fatura|detalhamento\s+dos\s+lancamentos|despesas\s+no\s+brasil|despesas\s+no\s+exterior)\b/.test(low) ||
      (/\bdata\b/.test(low) && /\b(?:descricao|estabelecimento|lancamento|lancamentos|historico|compra)\b/.test(low) && /\bvalor\b/.test(low))
    ) {
      return 'active';
    }

    return null;
  }

  function parsePdfLine(line, month, holderContext = null) {
    const rawLine = String(line || '').trim().replace(/^[•·▪▫►▶–—]\s*/, '');
    if (!rawLine) return null;

    // Reject percentage lines (e.g. CET / interest rate rows like "15/11 Juros 14,99%")
    if (/%/.test(rawLine.slice(-6))) return null;

    const date = rawLine.match(datePattern);
    if (!date) return null;

    let body = rawLine.slice(date[0].length).trim();
    if (!body) return null;

    // Handle 2-currency statements (Bradesco, BB, Caixa, Sicoob) that end domestic rows with "0,00" in the US$ column
    const trailingZeroUsd = body.match(/\s+(?:(?:US\$|USD|\$)\s*)?0,00\s*$/i);
    if (trailingZeroUsd) {
      const stripped = body.slice(0, trailingZeroUsd.index).trim();
      if (moneyEndPattern.test(stripped)) {
        body = stripped;
      }
    }

    const money = body.match(moneyEndPattern);
    if (!money) return null;

    const rawMoneyStr = money[1].trim();
    const moneyFlag = (money[2] || '').trim();
    const beforeMoney = body.slice(0, money.index).trim();

    // Reject credits, refunds, negative signs, parentheses around value
    if (
      /^-|^\(|[-(]\s*(?:R\$)?\s*$/.test(beforeMoney) ||
      /[-C]/i.test(moneyFlag) ||
      /-/.test(rawMoneyStr)
    ) {
      return null;
    }

    // Check for inline card last4 prefix like "•••• 8765 SUPERMERCADO" (Nubank / Inter)
    let inlineLast4 = null;
    const inlineCardMatch = beforeMoney.match(/^(?:[•*]{2,}\s*(\d{4})|final\s+(\d{4}))\s*[-–·:]?\s*/i);
    let description = beforeMoney;
    if (inlineCardMatch) {
      inlineLast4 = inlineCardMatch[1] || inlineCardMatch[2];
      description = beforeMoney.slice(inlineCardMatch[0].length).trim();
    }

    // If international line has trailing foreign currency + FX rate before the BRL amount
    // e.g. "OPENAI CHATGPT USD 20,00 5,85" -> clean trailing "USD 20,00 5,85" from description
    description = description
      .replace(/\s+(?:USD|US\$|EUR|GBP)\s+[\d.,]+(?:\s+[\d.,]+)?$/i, '')
      .replace(/\s+R\$$/i, '')
      .trim();

    if (isIgnoredDescription(description)) return null;

    const inst = extractInstallment(description);
    description = inst.description;
    if (isIgnoredDescription(description)) return null;

    const cents = Number(rawMoneyStr.replace(/[^0-9]/g, ''));
    // Guard against absurd parsed numbers (> R$ 500.000,00 in a single personal card purchase or <= 0)
    if (!description || !Number.isSafeInteger(cents) || cents <= 0 || cents > 50_000_000) return null;

    const m = monthFromToken(date[2]);
    const year = date[3]
      ? Number(date[3].length === 2 ? '20' + date[3] : date[3])
      : Number(month.slice(0, 4)) - Number(m > Number(month.slice(5)));
    const day = Number(date[1]);
    if (m < 1 || m > 12 || !day || day > new Date(year, m, 0).getDate()) return null;

    const cardLast4 = inlineLast4 || holderContext?.cardLast4 || null;
    const holderName = holderContext?.holderName || null;
    const isAdditional = Boolean(holderContext?.isAdditional);

    return {
      description,
      date: [year, String(m).padStart(2, '0'), String(day).padStart(2, '0')].join('-'),
      cents,
      index: inst.index,
      count: inst.count,
      category: inferCategory(description),
      holderName,
      cardLast4,
      isAdditional,
    };
  }

  function splitCsvRow(line, sep) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === sep && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseCsvText(text, month) {
    const rawLines = String(text || '')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!rawLines.length) return { rows: [], skipped: 0, holders: [] };

    const sample = rawLines[0];
    const counts = {
      ';': (sample.match(/;/g) || []).length,
      ',': (sample.match(/,/g) || []).length,
      '\t': (sample.match(/\t/g) || []).length,
    };
    const sep = counts[';'] >= counts[','] && counts[';'] >= counts['\t']
      ? ';'
      : counts['\t'] > counts[',']
        ? '\t'
        : ',';

    const firstCells = splitCsvRow(rawLines[0], sep).map((c) => cleanLower(c));

    let dateCol = firstCells.findIndex((c) => /^(data|date|dt|dia|data compra|data lancamento)$/.test(c));
    let descCol = firstCells.findIndex((c) => /^(title|titulo|descricao|description|estabelecimento|lancamento|historico|memo|compra)$/.test(c));
    let amountCol = firstCells.findIndex((c) => /^(amount|valor|value|total|valor r\$|valor \(r\$\))$/.test(c));
    let catCol = firstCells.findIndex((c) => /^(category|categoria)$/.test(c));
    let partCol = firstCells.findIndex((c) => /^(parcela|parcelas|installment|installments)$/.test(c));
    let holderCol = firstCells.findIndex((c) => /^(portador|titular|cartao|holder|cardholder|nome no cartao)$/.test(c));

    const hasHeader = dateCol !== -1 || descCol !== -1 || amountCol !== -1;
    const startIdx = hasHeader ? 1 : 0;
    if (!hasHeader) {
      dateCol = 0;
      descCol = 1;
      amountCol = firstCells.length >= 3 ? firstCells.length - 1 : 2;
    }

    const rows = [];
    let skipped = 0;

    for (let i = startIdx; i < rawLines.length; i++) {
      const cells = splitCsvRow(rawLines[i], sep);
      if (cells.length < 3) {
        skipped++;
        continue;
      }

      const dateVal = parseDateCell(dateCol >= 0 ? cells[dateCol] : cells[0], month);
      const rawDesc = descCol >= 0 ? cells[descCol] : cells[1];
      const cents = parseMoneyCell(amountCol >= 0 ? cells[amountCol] : cells[cells.length - 1]);

      if (!dateVal || !rawDesc || !cents || isIgnoredDescription(rawDesc)) {
        skipped++;
        continue;
      }

      let inst = extractInstallment(rawDesc);
      if (partCol >= 0 && cells[partCol]) {
        const partFromCol = extractInstallment(cells[partCol]);
        if (partFromCol.count > 1) {
          inst = { description: inst.description, index: partFromCol.index, count: partFromCol.count };
        }
      }

      const rawCat = catCol >= 0 ? cells[catCol] : '';
      const rawHolder = holderCol >= 0 ? cleanHolderName(cells[holderCol]) : null;
      rows.push({
        date: dateVal,
        description: inst.description,
        cents,
        index: inst.index,
        count: inst.count,
        category: inferCategory(inst.description, rawCat),
        holderName: rawHolder,
        cardLast4: null,
        isAdditional: false,
      });
    }

    return { rows, skipped, holders: summarizeHolders(rows) };
  }

  // Build ordered text lines for a single column (or full page) keeping Y coordinates
  function groupItemsIntoLines(items, colIndex) {
    const rows = [];
    const sorted = items
      .filter((t) => t.str && t.str.trim())
      .sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4]);

    for (const item of sorted) {
      const y = item.transform[5];
      if (!rows.length || Math.abs(rows.at(-1).y - y) > 4.0) {
        rows.push({ y, items: [] });
      }
      rows.at(-1).items.push(item);
    }

    const output = [];
    for (const row of rows) {
      const ordered = row.items.sort((a, b) => a.transform[4] - b.transform[4]);
      let line = '';
      let prevEndX = null;

      for (const item of ordered) {
        const chunk = item.str.trim();
        const x = item.transform[4];
        const w = Number(item.width) || chunk.length * 4.5;
        const gap = prevEndX == null ? 0 : x - prevEndX;

        // Split if two columns on the same Y weren't separated earlier:
        // e.g. left segment already ends in money and right segment starts a new date or summary label.
        // Keep trailing pure-money columns (e.g. BRL next to USD) on the same line.
        const chunkIsPureMoney = /^(?:(?:R\$|US\$|USD|\$)\s*)?-?\s*(?:\d{1,3}(?:\.\d{3})+|\d{1,6}),\d{2}(?:\s*(?:BRL|[CD+-]))?$/i.test(chunk);
        if (line && moneyEndPattern.test(line) && (datePattern.test(chunk + ' ') || (gap > 38 && !chunkIsPureMoney))) {
          output.push({ text: line.trim(), y: row.y, col: colIndex });
          line = '';
        }

        line = line ? line + ' ' + chunk : chunk;
        prevEndX = x + w;
      }

      if (line.trim()) {
        output.push({ text: line.trim(), y: row.y, col: colIndex });
      }
    }
    return output;
  }

  function countValidPurchaseLines(lines) {
    let count = 0;
    for (const l of lines) {
      const t = String(l.text || '').trim().replace(/^[•·▪▫►▶–—]\s*/, '');
      if (datePattern.test(t) && moneyEndPattern.test(t)) {
        const body = t.replace(datePattern, '').replace(moneyEndPattern, '').trim();
        if (!isIgnoredDescription(body)) count++;
      }
    }
    return count;
  }

  // Detect 2-column Brazilian bank statement layouts (Itaú, Santander, Bradesco, BTG, Caixa)
  // WITHOUT ever tearing single-column tables (Date+Description on left, Amount on right) in half!
  function extractPageLines(items, pageWidth = 595) {
    const valid = items.filter((t) => t.str && t.str.trim());
    if (!valid.length) return [];

    const singleColLines = groupItemsIntoLines(valid, 0);

    // Find a vertical gutter near the horizontal center (between 38% and 62% of page width)
    const minSplitX = pageWidth * 0.38;
    const maxSplitX = pageWidth * 0.62;
    let bestSplitX = null;
    let bestScore = -1;

    for (let sx = Math.round(minSplitX); sx <= Math.round(maxSplitX); sx += 8) {
      let leftCount = 0;
      let rightCount = 0;
      let crossing = 0;
      let leftDates = 0;
      let leftMoney = 0;
      let rightDates = 0;
      let rightMoney = 0;

      for (const it of valid) {
        const x0 = it.transform[4];
        const w = Math.max(0, Number(it.width) || it.str.trim().length * 4);
        const x1 = x0 + w;
        if (w > pageWidth * 0.55) continue;
        const txt = it.str.trim();
        const isD = datePattern.test(txt + ' ');
        const isM = moneyEndPattern.test(txt);
        if (x0 < sx - 4 && x1 > sx + 4) {
          crossing++;
        } else if (x1 <= sx + 4) {
          leftCount++;
          if (isD) leftDates++;
          if (isM) leftMoney++;
        } else {
          rightCount++;
          if (isD) rightDates++;
          if (isM) rightMoney++;
        }
      }

      // A TRUE 2-column statement MUST have BOTH dates AND money on the left side OR BOTH on the right side!
      // Single-column tables have dates on the left (leftMoney == 0) and money on the right (rightDates == 0).
      const leftSelfContained = leftDates >= 2 && leftMoney >= 2;
      const rightSelfContained = rightDates >= 2 && rightMoney >= 2;
      if (leftCount >= 8 && rightCount >= 8 && (leftSelfContained || rightSelfContained)) {
        const crossingRatio = crossing / Math.max(1, leftCount + rightCount);
        if (crossingRatio < 0.08) {
          const balance = Math.min(leftCount, rightCount);
          const score = balance - crossing * 10;
          if (score > bestScore) {
            bestScore = score;
            bestSplitX = sx;
          }
        }
      }
    }

    if (bestSplitX === null) {
      return singleColLines;
    }

    const leftItems = [];
    const rightItems = [];
    for (const it of valid) {
      const x0 = it.transform[4];
      const w = Math.max(0, Number(it.width) || it.str.trim().length * 4);
      const center = x0 + w / 2;
      if (center < bestSplitX) leftItems.push(it);
      else rightItems.push(it);
    }

    const twoColLines = [
      ...groupItemsIntoLines(leftItems, 0),
      ...groupItemsIntoLines(rightItems, 1),
    ];

    // Final safety guarantee: never adopt a 2-column split if it recognizes fewer purchases than single-column!
    const singleValid = countValidPurchaseLines(singleColLines);
    const twoValid = countValidPurchaseLines(twoColLines);
    if (twoValid >= singleValid && twoValid > 0) {
      return twoColLines;
    }
    return singleColLines;
  }

  function summarizeHolders(rows) {
    const map = new Map();
    for (const r of rows) {
      if (!r.holderName && !r.cardLast4) continue;
      const key = `${r.holderName || ''}|${r.cardLast4 || ''}`;
      const existing = map.get(key) || {
        key,
        holderName: r.holderName || (r.isAdditional ? `Adicional •••• ${r.cardLast4}` : `Cartão •••• ${r.cardLast4}`),
        cardLast4: r.cardLast4 || null,
        isAdditional: Boolean(r.isAdditional),
        count: 0,
        totalCents: 0,
      };
      existing.count++;
      existing.totalCents += r.cents;
      map.set(key, existing);
    }
    return [...map.values()];
  }

  function runParsePass(lines, month, respectIgnoredSections) {
    // Pre-pass: build map of cardLast4 -> holderName from any summary/header line in the document
    const last4ToHolder = new Map();
    for (const l of lines) {
      const h = detectCardHolderHeader(l.text);
      if (h && h.cardLast4 && h.holderName) {
        if (!last4ToHolder.has(h.cardLast4)) {
          last4ToHolder.set(h.cardLast4, {
            holderName: h.holderName,
            cardLast4: h.cardLast4,
            isAdditional: h.isAdditional,
          });
        }
      }
    }

    const rows = [];
    let skipped = 0;
    let ignoredSection = false;
    let currentHolder = null;
    let pending = null; // { text, y, col, linesCount }

    for (const lineObj of lines) {
      const text = String(lineObj.text || '').trim().replace(/^[•·▪▫►▶–—]\s*/, '');
      if (!text) continue;

      // 1. Check section transitions (e.g. "Próximas faturas" vs "Lançamentos atuais")
      if (respectIgnoredSections) {
        const sec = detectSectionChange(text);
        if (sec === 'ignore') {
          ignoredSection = true;
          pending = null;
          continue;
        }
        if (sec === 'active') {
          ignoredSection = false;
          pending = null;
          continue;
        }
      }

      // 2. Check cardholder / additional-card header (also re-activates transactions section if it's a card block!)
      const holder = detectCardHolderHeader(text);
      if (holder) {
        const enriched = holder.cardLast4 && !holder.holderName && last4ToHolder.has(holder.cardLast4)
          ? { ...last4ToHolder.get(holder.cardLast4), isAdditional: holder.isAdditional || last4ToHolder.get(holder.cardLast4).isAdditional }
          : holder;
        if (enriched.cardLast4 && enriched.holderName && !last4ToHolder.has(enriched.cardLast4)) {
          last4ToHolder.set(enriched.cardLast4, enriched);
        }
        if (!moneyEndPattern.test(text)) {
          currentHolder = enriched;
          ignoredSection = false;
        }
        pending = null;
        continue;
      }

      if (ignoredSection) continue;

      // 3. Flush pending if column changed or vertical distance is too large (different block!)
      if (pending && (pending.col !== lineObj.col || Math.abs(pending.y - lineObj.y) > 22)) {
        skipped++;
        pending = null;
      }

      const starts = datePattern.test(text);
      if (starts && pending) {
        skipped++;
        pending = null;
      }
      if (!starts && !pending) continue;

      // Never append non-purchase administrative lines (like "Limite de saque") to a pending date!
      if (!starts && pending && isIgnoredDescription(text)) {
        skipped++;
        pending = null;
        continue;
      }

      const combined = pending ? `${pending.text} ${text}` : text;

      if (!moneyEndPattern.test(combined)) {
        // Allow up to 2 wrapped continuation lines (total 3 lines) within 22pt vertical spacing
        const nextCount = pending ? pending.linesCount + 1 : 1;
        if (nextCount <= 3 && combined.length < 160 && !isIgnoredDescription(combined.replace(datePattern, '').trim())) {
          pending = { text: combined, y: lineObj.y, col: lineObj.col, linesCount: nextCount };
        } else {
          skipped++;
          pending = null;
        }
        continue;
      }

      pending = null;
      const row = parsePdfLine(combined, month, currentHolder);
      if (row) {
        if (row.cardLast4 && last4ToHolder.has(row.cardLast4)) {
          const info = last4ToHolder.get(row.cardLast4);
          if (!row.holderName || row.cardLast4 !== currentHolder?.cardLast4) {
            row.holderName = info.holderName;
            row.isAdditional = Boolean(info.isAdditional);
          }
        }
        rows.push(row);
      } else {
        skipped++;
      }
    }

    if (pending) skipped++;
    return { rows, skipped, holders: summarizeHolders(rows) };
  }

  // Parse an ordered list of extracted lines ({text, y, col} or plain strings)
  function parseLines(rawLines, month) {
    const lines = rawLines.map((l, idx) =>
      typeof l === 'string' ? { text: l.trim(), y: 800 - idx * 12, col: 0 } : l,
    );

    const primary = runParsePass(lines, month, true);
    if (primary.rows.length > 0) return primary;

    // Fallback safety net: if section filtering dropped everything, retry without section-ignoring
    // (still filtering out Limite de saque, totals, payments, etc. via isIgnoredDescription)
    return runParsePass(lines, month, false);
  }

  async function loadPdfJs() {
    try {
      const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      return pdfjs;
    } catch {
      const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/legacy/build/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/legacy/build/pdf.worker.min.mjs';
      return pdfjs;
    }
  }

  async function readPdf(file, month) {
    const pdfjs = await loadPdfJs();
    const request = pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, useSystemFonts: true });
    request.onPassword = (update, reason) => {
      const password = window.prompt(reason === 2 ? 'Senha incorreta. Digite novamente a senha do PDF.' : 'Digite a senha deste PDF.');
      if (password === null) {
        update(new Error('Leitura cancelada.'));
        return;
      }
      update(password);
    };
    const pdf = await request.promise;
    const allLines = [];
    let rawTextLength = 0;
    try {
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const viewport = page.getViewport({ scale: 1 });
        const { items } = await page.getTextContent();
        for (const it of items) {
          if (it.str) rawTextLength += it.str.trim().length;
        }
        const pageLines = extractPageLines(items, viewport?.width || 595);
        // Offset col by page so pending lines never merge across pages
        for (const l of pageLines) {
          allLines.push({ ...l, col: n * 10 + l.col });
        }
        page.cleanup();
      }
    } finally {
      await pdf.destroy();
    }
    const parsed = parseLines(allLines, month);
    return {
      ...parsed,
      rawTextLength,
      lineCount: allLines.length,
    };
  }

  async function read(file, month) {
    const name = String(file?.name || '').toLowerCase();
    const type = String(file?.type || '').toLowerCase();
    if (name.endsWith('.csv') || type.includes('csv') || type === 'text/plain') {
      const text = await file.text();
      return parseCsvText(text, month);
    }
    return readPdf(file, month);
  }

  // Auto-match a cardholder name detected in the PDF to a registered person in state.people
  function matchHolderToPerson(holderName, isAdditional, people) {
    if (!Array.isArray(people) || !people.length) return null;
    const owner = people.find((p) => p.isOwner) || people[0];
    if (!holderName) {
      return isAdditional ? null : owner?.id || null;
    }

    const hClean = cleanLower(holderName);
    const hTokens = hClean.split(' ').filter((t) => t.length >= 2);
    if (!hTokens.length) return isAdditional ? null : owner?.id || null;

    // 1. Exact full-name match
    for (const p of people) {
      if (cleanLower(p.name) === hClean) return p.id;
    }

    // 2. First-name exact match (e.g., person "Marcelly" matches "MARCELLY SOUZA SILVA")
    const firstMatches = people.filter((p) => {
      const pTokens = cleanLower(p.name).split(' ').filter((t) => t.length >= 2);
      return pTokens.length > 0 && hTokens[0] === pTokens[0];
    });
    if (firstMatches.length === 1) return firstMatches[0].id;

    // 3. Any distinctive token (>= 3 chars) from person's name present in holder tokens
    const tokenMatches = people.filter((p) => {
      const pTokens = cleanLower(p.name).split(' ').filter((t) => t.length >= 3);
      return pTokens.some((pt) => hTokens.includes(pt));
    });
    if (tokenMatches.length === 1) return tokenMatches[0].id;

    // 4. Prefix match on first name (>= 4 chars, e.g. "MARCEL" matching "Marcelly")
    const prefixMatches = people.filter((p) => {
      const pFirst = cleanLower(p.name).split(' ')[0] || '';
      return pFirst.length >= 4 && hTokens[0].length >= 4 && (pFirst.startsWith(hTokens[0]) || hTokens[0].startsWith(pFirst));
    });
    if (prefixMatches.length === 1) return prefixMatches[0].id;

    return null;
  }

  function baseSignature(cardId, month, row) {
    const norm = normalize(row.description);
    const idx = Math.max(1, Math.floor(row.index || 1));
    const cnt = Math.max(idx, Math.floor(row.count || 1));
    const cents = Math.round(Number(row.cents) || 0);
    return `${cardId}|${month}|${row.date}|${norm}|${cents}|${idx}/${cnt}`;
  }

  function assignKeys(cardId, month, rows) {
    const counts = new Map();
    return rows.map((row) => {
      const base = baseSignature(cardId, month, row);
      const occ = (counts.get(base) || 0) + 1;
      counts.set(base, occ);
      return {
        ...row,
        baseSignature: base,
        occurrenceIndex: occ,
        importKey: `${base}#${occ}`,
      };
    });
  }

  function reconcileIncremental(existingMonthSlices, cardId, month, parsedRows) {
    const existingExactKeys = new Map();
    const existingByBase = new Map();
    const existingInstallmentLoose = new Map();

    for (const slice of existingMonthSlices) {
      const base = baseSignature(cardId, month, {
        date: slice.date,
        description: slice.description,
        cents: slice.fullCents,
        index: slice.installmentNumber,
        count: slice.installmentsTotal,
      });
      const list = existingByBase.get(base) || [];
      list.push(slice.purchaseId);
      existingByBase.set(base, list);

      const computedKey = `${base}#${list.length}`;
      existingExactKeys.set(computedKey, slice.purchaseId);
      if (slice.importKey) existingExactKeys.set(slice.importKey, slice.purchaseId);

      if (slice.installmentsTotal > 1) {
        const looseKey = `${cardId}|${month}|${normalize(slice.description)}|${slice.fullCents}|${slice.installmentNumber}/${slice.installmentsTotal}`;
        const looseList = existingInstallmentLoose.get(looseKey) || [];
        looseList.push(slice.purchaseId);
        existingInstallmentLoose.set(looseKey, looseList);
      }
    }

    const keyed = assignKeys(cardId, month, parsedRows);
    const consumed = new Set();
    const items = [];

    for (const row of keyed) {
      let matchedId = null;

      const exact = existingExactKeys.get(row.importKey);
      if (exact && !consumed.has(exact)) matchedId = exact;

      if (!matchedId) {
        const pool = existingByBase.get(row.baseSignature) || [];
        const free = pool.find((id) => !consumed.has(id));
        if (free) matchedId = free;
      }

      if (!matchedId && row.count > 1) {
        const looseKey = `${cardId}|${month}|${normalize(row.description)}|${row.cents}|${row.index}/${row.count}`;
        const pool = existingInstallmentLoose.get(looseKey) || [];
        const free = pool.find((id) => !consumed.has(id));
        if (free) matchedId = free;
      }

      if (matchedId) {
        consumed.add(matchedId);
        items.push({ ...row, duplicate: true, matchedPurchaseId: matchedId });
      } else {
        items.push({ ...row, duplicate: false, matchedPurchaseId: null });
      }
    }

    return {
      items,
      newItems: items.filter((i) => !i.duplicate),
      duplicateItems: items.filter((i) => i.duplicate),
    };
  }

  return {
    read,
    parseCsvText,
    parsePdfLine,
    parseLines,
    extractPageLines,
    detectCardHolderHeader,
    matchHolderToPerson,
    isIgnoredDescription,
    normalize,
    inferCategory,
    baseSignature,
    assignKeys,
    reconcileIncremental,
  };
})();
