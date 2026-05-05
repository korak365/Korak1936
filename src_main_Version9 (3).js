// Apify SDK - toolkit for building Apify Actors (https://docs.apify.com/sdk/js/)
import { Actor } from 'apify';
import { CheerioCrawler, Dataset } from 'crawlee';

// Initialize Actor runtime
await Actor.init();

// Input defined in .actor/input_schema.json
const {
    startUrls = ['https://www.example-jobboard.com/jobs?query=software+engineer&location=San+Francisco'],
    jurisdictions = ['California'],
    maxRequestsPerCrawl = 200,
    currency = 'USD',
    normalizeToNumber = true
} = (await Actor.getInput()) ?? {};

// Proxy configuration (recommended in production)
const proxyConfiguration = await Actor.createProxyConfiguration();

// Utility: attempt to parse salary amounts from a salary string
function parseSalaryRange(salaryText) {
    if (!salaryText || typeof salaryText !== 'string') return { salaryMin: null, salaryMax: null, currency: null };
    // Normalize common currency symbols to a token
    const text = salaryText.replace(/\u00A0/g, ' ').trim();
    // Find currency symbol or code
    const currencyMatch = text.match(/(\$|USD|EUR|£|GBP|CAD|AUD)/i);
    const currency = currencyMatch ? currencyMatch[1] : null;

    // Extract all numbers that look like money (e.g., 120000, 120,000, 120k, 120k-150k, 120k/year)
    // Convert shorthand k/K to thousands
    const numberMatches = [...text.matchAll(/(\d{1,3}(?:[,\d]{0,}|(?:\.\d+)?)(?:k|K)?)/g)].map(m => m[1]);
    const nums = numberMatches.map(s => {
        let val = s.replace(/,/g, '');
        let k = false;
        if (/[kK]$/.test(val)) {
            k = true;
            val = val.replace(/[kK]$/, '');
        }
        const n = parseFloat(val);
        if (Number.isNaN(n)) return null;
        return k ? n * 1000 : n;
    }).filter(n => n !== null);

    if (nums.length === 0) return { salaryMin: null, salaryMax: null, currency };

    if (nums.length === 1) return { salaryMin: nums[0], salaryMax: nums[0], currency };

    // If multiple numbers, assume first is min, last is max
    return { salaryMin: nums[0], salaryMax: nums[nums.length - 1], currency };
}

// CheerioCrawler used for static content (fast). If target boards are client-rendered, use PlaywrightCrawler instead.
const crawler = new CheerioCrawler({
    proxyConfiguration,
    maxRequestsPerCrawl,
    async requestHandler({ enqueueLinks, request, $, log }) {
        log.info('Processing', { url: request.loadedUrl });

        // Enqueue internal listing and job detail pages (adjust globs for your targets)
        try {
            await enqueueLinks({
                globs: ['**/jobs/**', '**/job/**', '**/position/**', '**/listings/**']
            });
        } catch (err) {
            log.warning('enqueueLinks failed', { error: err.message });
        }

        const items = [];

        // Example: listing item selector fallbacks. Update selectors per site.
        $('.job, .job-listing, .listing, .job-card, article').each((i, el) => {
            try {
                const $el = $(el);
                const jobTitle = $el.find('.job-title, h2, h3, .title').first().text().trim() || null;
                const company = $el.find('.company, .company-name, .employer').first().text().trim() || null;
                const location = $el.find('.location, .job-location').first().text().trim() || null;
                // Salary may be on listing or detail page
                const salaryText = $el.find('.salary, .compensation, .pay, .salary-range').first().text().trim() || null;
                const urlAnchor = $el.find('a[href]').first();
                const href = urlAnchor.attr('href') || '';
                const url = href.startsWith('http') ? href : (href ? new URL(href, request.loadedUrl).toString() : request.loadedUrl);

                const record = {
                    jobTitle,
                    company,
                    location,
                    salaryText,
                    jurisdictionTags: jurisdictions,
                    source: request.loadedUrl,
                    url,
                    fetchedAt: new Date().toISOString()
                };

                if (normalizeToNumber && salaryText) {
                    const parsed = parseSalaryRange(salaryText);
                    record.salaryMin = parsed.salaryMin;
                    record.salaryMax = parsed.salaryMax;
                    record.currency = parsed.currency || currency;
                } else {
                    record.salaryMin = null;
                    record.salaryMax = null;
                    record.currency = currency;
                }

                if (jobTitle && url) items.push(record);
            } catch (e) {
                // ignore per-item errors
            }
        });

        // Fallback: try parsing a job detail page if no listing nodes found
        if (items.length === 0) {
            const jobTitle = $('h1, .job-title, .posting-title').first().text().trim() || null;
            if (jobTitle) {
                const company = $('.company, .employer, .company-name').first().text().trim() || null;
                const location = $('.location, .job-location').first().text().trim() || null;
                const salaryText = $('.salary, .compensation, .pay, .salary-range').first().text().trim() || null;
                const url = request.loadedUrl;

                const record = {
                    jobTitle,
                    company,
                    location,
                    salaryText,
                    jurisdictionTags: jurisdictions,
                    source: request.loadedUrl,
                    url,
                    fetchedAt: new Date().toISOString()
                };

                if (normalizeToNumber && salaryText) {
                    const parsed = parseSalaryRange(salaryText);
                    record.salaryMin = parsed.salaryMin;
                    record.salaryMax = parsed.salaryMax;
                    record.currency = parsed.currency || currency;
                } else {
                    record.salaryMin = null;
                    record.salaryMax = null;
                    record.currency = currency;
                }

                items.push(record);
            }
        }

        for (const it of items) {
            log.info('Saving job salary record', { jobTitle: it.jobTitle, company: it.company, url: it.url });
            await Dataset.pushData(it);
        }
    }
});

await crawler.run(startUrls);

await Actor.exit();