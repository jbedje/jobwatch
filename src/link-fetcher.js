/**
 * link-fetcher.js
 * Tente de récupérer le contenu d'une URL de fiche de poste
 * sans authentification (JSON-LD, meta tags, HTML brut).
 *
 * Utilisé notamment pour enrichir les offres LinkedIn reçues par email.
 */

const axios = require('axios');
const cheerio = require('cheerio');

// Headers imitant un navigateur classique
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection': 'keep-alive',
};

const FETCH_TIMEOUT = 10000; // 10s

/**
 * Résultat d'un fetch :
 * {
 *   success: boolean,
 *   description: string|null,  ← texte enrichi (description complète du poste)
 *   extra: object,             ← champs supplémentaires (skills, salaire, etc.)
 *   reason: string,            ← explication si échec
 * }
 */

/**
 * Tente de récupérer la description complète d'une offre via son URL.
 * Stratégies tentées dans l'ordre :
 *  1. JSON-LD (schema.org/JobPosting) — le plus fiable sans auth
 *  2. Open Graph / meta description
 *  3. HTML brut (extraction heuristique)
 *
 * @param {string} url
 * @returns {Promise<{success, description, extra, reason}>}
 */
async function fetchJobDescription(url) {
  let html;
  let finalUrl = url;

  try {
    const res = await axios.get(url, {
      headers: HEADERS,
      timeout: FETCH_TIMEOUT,
      maxRedirects: 5,
      // Stocker l'URL finale après redirections
      onRedirect: (res) => { finalUrl = res.headers.location || finalUrl; },
    });
    html = res.data;
    finalUrl = res.request?.res?.responseUrl || finalUrl;
  } catch (err) {
    return { success: false, description: null, extra: {}, reason: `Erreur réseau: ${err.message}` };
  }

  // Vérifier si on a été redirigé vers une page de login
  if (_isLoginPage(html, finalUrl)) {
    return { success: false, description: null, extra: {}, reason: 'Authentification requise (page de login détectée)' };
  }

  const $ = cheerio.load(html);

  // ── Stratégie 1 : JSON-LD (schema.org JobPosting) ──────────────────────────
  const jsonLdResult = _extractFromJsonLd($);
  if (jsonLdResult.success) return jsonLdResult;

  // ── Stratégie 2 : Meta tags Open Graph ─────────────────────────────────────
  const metaResult = _extractFromMeta($);
  if (metaResult.success) return metaResult;

  // ── Stratégie 3 : HTML heuristique ─────────────────────────────────────────
  const htmlResult = _extractFromHtml($, finalUrl);
  if (htmlResult.success) return htmlResult;

  return { success: false, description: null, extra: {}, reason: 'Aucune donnée exploitable trouvée' };
}

// ── Helpers privés ─────────────────────────────────────────────────────────────

function _isLoginPage(html, url) {
  const loginPatterns = [
    /linkedin\.com\/login/i,
    /linkedin\.com\/authwall/i,
    /connexion.*linkedin/i,
    /"authwall"/i,
    /sign in to view/i,
    /Connectez-vous pour voir/i,
  ];
  return loginPatterns.some(p => p.test(html) || p.test(url));
}

function _extractFromJsonLd($) {
  let found = null;

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html());
      // Gérer tableau ou objet unique
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        if (item['@type'] === 'JobPosting') {
          found = item;
          break;
        }
      }
    } catch (e) { /* JSON invalide, on passe */ }
    if (found) return false; // break
  });

  if (!found) return { success: false, description: null, extra: {}, reason: 'Pas de JSON-LD JobPosting' };

  const description = _cleanHtml(found.description || '');
  if (description.length < 80) {
    return { success: false, description: null, extra: {}, reason: 'JSON-LD trouvé mais description trop courte' };
  }

  return {
    success: true,
    description,
    extra: {
      title: found.title,
      company: found.hiringOrganization?.name,
      location: found.jobLocation?.address?.addressLocality,
      employmentType: found.employmentType,
      datePosted: found.datePosted,
      validThrough: found.validThrough,
      skills: found.skills,
      salary: found.baseSalary?.value?.value,
    },
    reason: 'JSON-LD',
  };
}

function _extractFromMeta($) {
  const description =
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="description"]').attr('content') || '';

  if (description.length < 80) {
    return { success: false, description: null, extra: {}, reason: 'Meta description trop courte' };
  }

  return {
    success: true,
    description: description.trim(),
    extra: {
      title: $('meta[property="og:title"]').attr('content'),
    },
    reason: 'meta tags',
  };
}

function _extractFromHtml($, url) {
  // Heuristiques pour les pages d'offres d'emploi génériques
  const selectors = [
    '.job-description',
    '.job-details',
    '.offer-description',
    '[class*="description"]',
    '[class*="job-detail"]',
    'article',
    'main',
  ];

  for (const sel of selectors) {
    const text = $(sel).first().text().trim();
    if (text.length > 150) {
      return { success: true, description: text.slice(0, 3000), extra: {}, reason: `HTML heuristique (${sel})` };
    }
  }

  return { success: false, description: null, extra: {}, reason: 'HTML: aucun bloc texte suffisant' };
}

function _cleanHtml(html) {
  // Supprimer les tags HTML et normaliser les espaces
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { fetchJobDescription };
