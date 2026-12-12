with open('index.html', 'r', encoding='utf-8') as f:
    content = f.read()

# Insert charts panel after the demand subview-panel closes
old = """                        </div>
                    </div>

                    <!-- Wave 14: ECharts views over the tab collectors, in a collapsible panel. -->"""

new = """                        </div>
                    </div>

                    <!-- Wave 14: ECharts views as a subview, not a foldable panel -->
                    <div class="subview-panel" data-subview="charts" role="tabpanel" aria-label="Charts" aria-hidden="true">
                        <header class="view-head" style="margin-top:0;">
                            <div id="chartsMeta" class="view-note">Loading charts...</div>
                            <button id="chartsRefreshBtn" class="mini-btn">&#8635; Rebuild</button>
                            <button id="chartsPrintBtn" class="mini-btn">&#128424; Print</button>
                        </header>
                        <div id="chartsHost" class="view-note"></div>
                        <div class="chart-requests" style="margin-top:12px;"></div>
                        <button id="requestRidersBtn" class="action-btn secondary small" style="width:100%;margin-top:6px;" onclick="requestChart('chartRiders')">Riders by route</button>
                        <button id="requestLoadFactorBtn" class="action-btn secondary small" style="width:100%;margin-top:6px;" onclick="requestChart('chartLoadFactor')">Load factor by route</button>
                        <button id="requestUnmetBtn" class="action-btn secondary small" style="width:100%;margin-top:6px;" onclick="requestChart('chartUnmet')">Unmet demand by route</button>
                        <button id="requestBoardingsBtn" class="action-btn secondary small" style="width:100%;margin-top:6px;" onclick="requestChart('chartBoardings')">Boardings by stop (top 20)</button>
                        <button id="requestCoverageBtn" class="action-btn secondary small" style="width:100%;margin-top:6px;" onclick="requestChart('chartCoverage')">Coverage ladder</button>
                        <button id="requestMutualBtn" class="action-btn secondary small" style="width:100%;margin-top:6px;" onclick="requestChart('chartMutual')">Mutual correspondence</button>
                    </div>

                    <!-- Wave 14: ECharts views over the tab collectors, in a collapsible panel. (old marker to be removed)"""

if old in content:
    content = content.replace(old, new)
    print('Inserted charts panel')
else:
    print('Pattern not found')
    # Try alternative - find where to insert
    marker = '                    <!-- Wave 14: ECharts views over the tab collectors, in a collapsible panel. -->'
    if marker in content:
        idx = content.find(marker)
        before = content[:idx]
        after = content[idx:]
        print(f'Marker at {idx}, inserting before it')
    else:
        print('Marker also not found')

with open('index.html', 'w', encoding='utf-8') as f:
    f.write(content)
print('Done')
