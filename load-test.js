import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

// Custom metrics
const errorRate = new Rate('errors');

export const options = {
    stages: [
        { duration: '30s', target: 50 },    // Ramp up to 50 users
        { duration: '1m', target: 100 },    // Ramp up to 100 users
        { duration: '2m', target: 100 },    // Stay at 100 users for 2 mins
        { duration: '30s', target: 200 },   // Spike to 200 users
        { duration: '1m', target: 200 },    // Stay at 200 users
        { duration: '30s', target: 0 },     // Ramp down
    ],
    thresholds: {
        'http_req_duration': ['p(95)<500', 'p(99)<1000'], // 95% under 500ms, 99% under 1s
        'http_req_failed': ['rate<0.01'],  // Less than 1% errors
        'errors': ['rate<0.05'],            // Less than 5% application errors
    },
};

export default function () {
    const BASE_URL = 'http://localhost:3000';
    
    // Test 1: Health check
    let healthRes = http.get(`${BASE_URL}/health`);
    check(healthRes, {
        'health check status is 200': (r) => r.status === 200,
        'health check returns healthy': (r) => {
            try {
                return r.body && JSON.parse(r.body).status === 'healthy';
            } catch (e) {
                return false;
            }
        },
    }) || errorRate.add(1);

    sleep(0.5);

    // Test 2: Status endpoint
    let statusRes = http.get(`${BASE_URL}/status`);
    check(statusRes, {
        'status endpoint is 200': (r) => r.status === 200,
        'status has uptime': (r) => {
            try {
                return r.body && JSON.parse(r.body).uptime > 0;
            } catch (e) {
                return false;
            }
        },
    }) || errorRate.add(1);

    sleep(0.5);

    // Test 3: Metrics endpoint
    let metricsRes = http.get(`${BASE_URL}/metrics`);
    check(metricsRes, {
        'metrics endpoint is 200': (r) => r.status === 200,
        'metrics contains data': (r) => r.body.includes('mcp_requests_total'),
    }) || errorRate.add(1);

    sleep(0.5);

    // Test 4: List tools endpoint
    const listToolsPayload = JSON.stringify({});
    const listToolsParams = {
        headers: { 'Content-Type': 'application/json' },
    };
    
    let listToolsRes = http.post(`${BASE_URL}/mcp/list-tools`, listToolsPayload, listToolsParams);
    check(listToolsRes, {
        'list tools status is 200': (r) => r.status === 200,
        'list tools returns tools array': (r) => {
            try {
                const body = r.body && JSON.parse(r.body);
                return body && body.tools && body.tools.length > 0;
            } catch (e) {
                return false;
            }
        },
    }) || errorRate.add(1);

    sleep(1);
}

export function handleSummary(data) {
    return {
        'stdout': textSummary(data, { indent: ' ', enableColors: true }),
    };
}

function textSummary(data, options = {}) {
    const indent = options.indent || '';
    const enableColors = options.enableColors || false;
    
    let summary = '\n';
    summary += indent + '█ Load Test Summary\n';
    summary += indent + '═'.repeat(60) + '\n\n';
    
    // Test duration
    const duration = data.state.testRunDurationMs / 1000;
    summary += indent + `Duration: ${duration.toFixed(2)}s\n`;
    
    // Virtual users
    summary += indent + `Max VUs: ${data.metrics.vus_max.values.max}\n\n`;
    
    // HTTP requests
    const requests = data.metrics.http_reqs.values.count;
    const rps = data.metrics.http_reqs.values.rate.toFixed(2);
    summary += indent + `Total Requests: ${requests}\n`;
    summary += indent + `Requests/sec: ${rps}\n\n`;
    
    // Response times
    summary += indent + `Response Times:\n`;
    summary += indent + `  Average: ${data.metrics.http_req_duration.values.avg.toFixed(2)}ms\n`;
    summary += indent + `  Median:  ${data.metrics.http_req_duration.values.med.toFixed(2)}ms\n`;
    summary += indent + `  p(95):   ${data.metrics.http_req_duration.values['p(95)'].toFixed(2)}ms\n`;
    summary += indent + `  p(99):   ${data.metrics.http_req_duration.values['p(99)'].toFixed(2)}ms\n`;
    summary += indent + `  Max:     ${data.metrics.http_req_duration.values.max.toFixed(2)}ms\n\n`;
    
    // Success rate
    const failedReqs = data.metrics.http_req_failed?.values.rate || 0;
    const successRate = ((1 - failedReqs) * 100).toFixed(2);
    summary += indent + `Success Rate: ${successRate}%\n`;
    summary += indent + `Failed Requests: ${(failedReqs * 100).toFixed(2)}%\n\n`;
    
    // Thresholds
    summary += indent + `Thresholds:\n`;
    for (const [name, threshold] of Object.entries(data.metrics)) {
        if (threshold.thresholds) {
            for (const [thName, thData] of Object.entries(threshold.thresholds)) {
                const status = thData.ok ? '✓' : '✗';
                summary += indent + `  ${status} ${thName}\n`;
            }
        }
    }
    
    return summary;
}
